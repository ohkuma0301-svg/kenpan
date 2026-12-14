import { computeInspectionAreaPt } from './inspectionArea';
import { isArtworkPlateRole } from './plateClassifier';
import { resolveRuleSeverity } from './profiles';
import {
  BoxRectPt,
  PageGeometry,
  PageSeparationData,
  PlateInfo,
  PreflightIssue,
  PreflightRuleConfig,
} from './types';

interface PixelBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function getInspectionPixelBounds(
  sepData: PageSeparationData,
  geometry: PageGeometry,
  ruleConfig: PreflightRuleConfig,
): { bounds: PixelBounds; ptPerPxX: number; ptPerPxY: number } {
  const mediaW = Math.max(1, geometry.mediaBoxPt.x1 - geometry.mediaBoxPt.x0);
  const mediaH = Math.max(1, geometry.mediaBoxPt.y1 - geometry.mediaBoxPt.y0);
  const pxPerPtX = sepData.width / mediaW;
  const pxPerPtY = sepData.height / mediaH;
  const areaPt = computeInspectionAreaPt(geometry, ruleConfig);

  const x0 = Math.max(0, Math.min(sepData.width - 1, Math.floor(areaPt.x0 * pxPerPtX)));
  const y0 = Math.max(0, Math.min(sepData.height - 1, Math.floor(areaPt.y0 * pxPerPtY)));
  const x1 = Math.max(x0, Math.min(sepData.width - 1, Math.ceil(areaPt.x1 * pxPerPtX) - 1));
  const y1 = Math.max(y0, Math.min(sepData.height - 1, Math.ceil(areaPt.y1 * pxPerPtY) - 1));

  return {
    bounds: { x0, y0, x1, y1 },
    ptPerPxX: mediaW / sepData.width,
    ptPerPxY: mediaH / sepData.height,
  };
}

function pixelRectToPt(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  ptPerPxX: number,
  ptPerPxY: number,
): BoxRectPt {
  return {
    x0: minX * ptPerPxX,
    y0: minY * ptPerPxY,
    x1: (maxX + 1) * ptPerPxX,
    y1: (maxY + 1) * ptPerPxY,
  };
}

function getArtworkChannels(
  sepData: PageSeparationData,
  plates: PlateInfo[],
  targetPlateId?: string,
): Array<{ plate: PlateInfo; data: Uint8Array }> {
  const plateById = new Map(plates.map((p) => [p.id, p]));
  const result: Array<{ plate: PlateInfo; data: Uint8Array }> = [];
  for (const ch of sepData.channels) {
    if (targetPlateId && ch.plateId !== targetPlateId) continue;
    const plate = plateById.get(ch.plateId);
    if (!plate || !isArtworkPlateRole(plate.role)) continue;
    result.push({ plate, data: ch.data });
  }
  return result;
}

/**
 * 4 方向のいずれかで 0% 空白に接し、逆方向の内側に向けて階調が濃くなっている
 * 「グラデーション 0% 落ち（ハードエッジ）」境界ピクセルかを判定する。
 */
function isGradientHardEdgePixel(
  data: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  val: number,
  edgeMinRaw: number,
  edgeMaxRaw: number,
): boolean {
  if (val < edgeMinRaw || val > edgeMaxRaw) return false;

  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  for (const [dx, dy] of dirs) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    // 隣接側が 0% 空白であること
    if (data[ny * width + nx] !== 0) continue;

    // 逆方向（グラデーションの内側）に少なくとも 2 段階以上の連続した階調上昇があるかを確認
    // （単色矩形の 1px アンチエイリアス縁では 1 回しか上昇しないため誤検知しない）
    let riseSteps = 0;
    let prev = val;
    for (let dist = 2; dist <= 24; dist += 2) {
      const ix = x - dx * dist;
      const iy = y - dy * dist;
      if (ix < 0 || iy < 0 || ix >= width || iy >= height) break;
      const iv = data[iy * width + ix];
      if (iv === 0) break;
      if (iv > prev + 1 && iv - val <= 110) {
        riseSteps += 1;
        prev = iv;
        if (riseSteps >= 2) return true;
      }
    }
  }

  return false;
}

/**
 * 分版ラスタライズデータから、検査エリア内の総インキ量（TAC）超過と
 * 分版ごとの網点異常 3 種（ハイライト飛び・0% 落ちハードエッジ・シャドウ潰れ）を解析する。
 */
export function analyzePageTacAndHalftone(
  sepData: PageSeparationData,
  geometry: PageGeometry,
  plates: PlateInfo[],
  ruleConfig: PreflightRuleConfig,
): PreflightIssue[] {
  const artworkChannels = getArtworkChannels(sepData, plates);
  if (artworkChannels.length === 0) return [];

  const { bounds, ptPerPxX, ptPerPxY } = getInspectionPixelBounds(sepData, geometry, ruleConfig);
  const { width, height } = sepData;
  const pageNumber = geometry.pageNumber;
  const areaPixelCount = Math.max(1, (bounds.x1 - bounds.x0 + 1) * (bounds.y1 - bounds.y0 + 1));

  const issues: PreflightIssue[] = [];

  // 1. 総インキ量（TAC）超過解析（白版・ニス・抜き型は artworkChannels から除外済み）
  const tacSeverity = resolveRuleSeverity(ruleConfig, 'tacExceeded');
  if (tacSeverity) {
    const tacLimitRaw = ((ruleConfig.maxTacPercent + 0.5) / 100) * 255;
    let overCount = 0;
    let maxTacRaw = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;

    for (let y = bounds.y0; y <= bounds.y1; y += 1) {
      const rowOffset = y * width;
      for (let x = bounds.x0; x <= bounds.x1; x += 1) {
        const idx = rowOffset + x;
        let sumRaw = 0;
        for (let c = 0; c < artworkChannels.length; c += 1) {
          sumRaw += artworkChannels[c].data[idx];
        }
        if (sumRaw > maxTacRaw) maxTacRaw = sumRaw;
        if (sumRaw > tacLimitRaw) {
          overCount += 1;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (overCount >= 4) {
      const maxTacPercent = Math.round((maxTacRaw / 255) * 1000) / 10;
      const areaPercent = (overCount / areaPixelCount) * 100;
      issues.push({
        id: `p${pageNumber}-tac-exceeded`,
        ruleId: 'tac-exceeded',
        pageNumber,
        severity: tacSeverity,
        category: 'tac',
        title: `総インキ量（TAC）が上限を超過しています（最大 ${maxTacPercent.toFixed(1)}%）`,
        detail: `絵柄版合算（白版・抜き型・ニス除外）の総インキ量が最大 ${maxTacPercent.toFixed(1)}% に達しています（超過面積: 検査エリアの ${areaPercent.toFixed(2)}%）。`,
        measuredValue: `最大 ${maxTacPercent.toFixed(1)}% (超過 ${areaPercent.toFixed(2)}%)`,
        thresholdValue: `${ruleConfig.maxTacPercent}% 以下`,
        recommendation:
          '裏移り・乾燥不良・ブロッキングを防ぐため、UCR / GCR による下色除去やインキ総量制限付きプロファイルでの CMYK 再分解を行ってください。',
        bboxPt: pixelRectToPt(minX, minY, maxX, maxY, ptPerPxX, ptPerPxY),
      });
    }
  }

  // 2. 分版ごとの網点異常 3 パターン解析
  const hlSeverity = resolveRuleSeverity(ruleConfig, 'highlightDotTooLow');
  const edgeSeverity = resolveRuleSeverity(ruleConfig, 'gradientHardEdge');
  const shSeverity = resolveRuleSeverity(ruleConfig, 'shadowDotTooHigh');

  const minHlRaw = Math.max(1, Math.round((ruleConfig.minHighlightDotPercent / 100) * 255));
  const maxShRaw = Math.min(254, Math.round((ruleConfig.maxShadowDotPercent / 100) * 255));
  const edgeMinRaw = Math.max(2, Math.round(((ruleConfig.minHighlightDotPercent * 0.5) / 100) * 255));
  const edgeMaxRaw = Math.min(85, Math.round(((ruleConfig.minHighlightDotPercent + 10) / 100) * 255));

  for (const { plate, data } of artworkChannels) {
    let hlCount = 0;
    let hlMinRaw = 255;
    let hlMinX = width;
    let hlMinY = height;
    let hlMaxX = 0;
    let hlMaxY = 0;

    let edgeCount = 0;
    let edgeMinVal = 255;
    let edgeMinX = width;
    let edgeMinY = height;
    let edgeMaxX = 0;
    let edgeMaxY = 0;

    let shCount = 0;
    let shMaxRaw = 0;
    let shMinX = width;
    let shMinY = height;
    let shMaxX = 0;
    let shMaxY = 0;

    for (let y = bounds.y0; y <= bounds.y1; y += 1) {
      const rowOffset = y * width;
      for (let x = bounds.x0; x <= bounds.x1; x += 1) {
        const idx = rowOffset + x;
        const v = data[idx];
        if (v === 0 || v === 255) continue;

        // A. ハイライト飛び（アンチエイリアス 1px 縁除外のため 4 近傍チェック）
        if (hlSeverity && v >= 1 && v < minHlRaw) {
          let neighbors = 0;
          if (x > bounds.x0 && data[idx - 1] >= 1 && data[idx - 1] < minHlRaw) neighbors += 1;
          if (x < bounds.x1 && data[idx + 1] >= 1 && data[idx + 1] < minHlRaw) neighbors += 1;
          if (y > bounds.y0 && data[idx - width] >= 1 && data[idx - width] < minHlRaw) neighbors += 1;
          if (y < bounds.y1 && data[idx + width] >= 1 && data[idx + width] < minHlRaw) neighbors += 1;
          if (neighbors >= 2) {
            hlCount += 1;
            if (v < hlMinRaw) hlMinRaw = v;
            if (x < hlMinX) hlMinX = x;
            if (y < hlMinY) hlMinY = y;
            if (x > hlMaxX) hlMaxX = x;
            if (y > hlMaxY) hlMaxY = y;
          }
        }

        // B. グラデーション 0% 落ち（ハードエッジ）
        if (
          edgeSeverity &&
          isGradientHardEdgePixel(data, width, height, x, y, v, edgeMinRaw, edgeMaxRaw)
        ) {
          edgeCount += 1;
          if (v < edgeMinVal) edgeMinVal = v;
          if (x < edgeMinX) edgeMinX = x;
          if (y < edgeMinY) edgeMinY = y;
          if (x > edgeMaxX) edgeMaxX = x;
          if (y > edgeMaxY) edgeMaxY = y;
        }

        // C. シャドウ潰れ（上限超かつ 100% ベタ未満、アンチエイリアス縁除外）
        if (shSeverity && v > maxShRaw && v <= 254) {
          let neighbors = 0;
          if (x > bounds.x0 && data[idx - 1] > maxShRaw && data[idx - 1] <= 254) neighbors += 1;
          if (x < bounds.x1 && data[idx + 1] > maxShRaw && data[idx + 1] <= 254) neighbors += 1;
          if (y > bounds.y0 && data[idx - width] > maxShRaw && data[idx - width] <= 254) neighbors += 1;
          if (y < bounds.y1 && data[idx + width] > maxShRaw && data[idx + width] <= 254) neighbors += 1;
          if (neighbors >= 2) {
            shCount += 1;
            if (v > shMaxRaw) shMaxRaw = v;
            if (x < shMinX) shMinX = x;
            if (y < shMinY) shMinY = y;
            if (x > shMaxX) shMaxX = x;
            if (y > shMaxY) shMaxY = y;
          }
        }
      }
    }

    if (hlSeverity && hlCount >= 8) {
      const minPct = Math.round((hlMinRaw / 255) * 1000) / 10;
      issues.push({
        id: `p${pageNumber}-hl-${plate.id}`,
        ruleId: 'highlight-dot-too-low',
        pageNumber,
        severity: hlSeverity,
        category: 'halftone',
        title: `ハイライト網点飛びリスク（${plate.name}: 最小 ${minPct.toFixed(1)}%）`,
        detail: `${plate.name} 版に最小 ${minPct.toFixed(1)}% の極小網点領域が存在します（基準 ${ruleConfig.minHighlightDotPercent}% 以上）。製版・印刷時に網点が飛ぶリスクがあります。`,
        measuredValue: `${plate.name} ${minPct.toFixed(1)}%`,
        thresholdValue: `${ruleConfig.minHighlightDotPercent}% 以上または 0%`,
        recommendation: `ハイライトの網点を ${ruleConfig.minHighlightDotPercent}% 以上へ引き上げるか、0% へ完全に落としてください。`,
        bboxPt: pixelRectToPt(hlMinX, hlMinY, hlMaxX, hlMaxY, ptPerPxX, ptPerPxY),
      });
    }

    if (edgeSeverity && edgeCount >= 6) {
      const edgePct = Math.round((edgeMinVal / 255) * 1000) / 10;
      issues.push({
        id: `p${pageNumber}-edge-${plate.id}`,
        ruleId: 'gradient-hard-edge',
        pageNumber,
        severity: edgeSeverity,
        category: 'halftone',
        title: `グラデーション 0% 落ち（ハードエッジ）を検出（${plate.name}）`,
        detail: `${plate.name} 版で ${edgePct.toFixed(1)}% 付近のハイライト階調が 0% へ急峻に切れる境界が見つかりました。フレキソ・グラビア印刷で目立つ段差（ハードエッジ）になりやすい箇所です。`,
        measuredValue: `${plate.name} 境界約 ${edgePct.toFixed(1)}% → 0%`,
        thresholdValue: '0% 落ち境界の回避または最小網点維持',
        recommendation:
          'グラデーション終端を最小網点（例: 3〜5%）で止めて地色へ馴染ませるか、絵柄の境界・塗り足し側へ逃がしてください。',
        bboxPt: pixelRectToPt(edgeMinX, edgeMinY, edgeMaxX, edgeMaxY, ptPerPxX, ptPerPxY),
      });
    }

    if (shSeverity && shCount >= 8) {
      const maxPct = Math.round((shMaxRaw / 255) * 1000) / 10;
      issues.push({
        id: `p${pageNumber}-sh-${plate.id}`,
        ruleId: 'shadow-dot-too-high',
        pageNumber,
        severity: shSeverity,
        category: 'halftone',
        title: `シャドウ網点潰れリスク（${plate.name}: 最大 ${maxPct.toFixed(1)}%）`,
        detail: `${plate.name} 版に ${maxPct.toFixed(1)}%（100% 未満かつ上限 ${ruleConfig.maxShadowDotPercent}% 超）の高網点領域があります。ドットゲインによりベタと区別がつかず潰れる恐れがあります。`,
        measuredValue: `${plate.name} ${maxPct.toFixed(1)}%`,
        thresholdValue: `${ruleConfig.maxShadowDotPercent}% 以下または 100% ベタ`,
        recommendation: `シャドウ部の網点を ${ruleConfig.maxShadowDotPercent}% 以下へ抑えるか、100% ベタへ統一してください。`,
        bboxPt: pixelRectToPt(shMinX, shMinY, shMaxX, shMaxY, ptPerPxX, ptPerPxY),
      });
    }
  }

  return issues;
}

/**
 * 総インキ量（TAC）ヒートマップのオーバーレイ RGBA 画像を生成する。
 */
export function buildTacHeatmapRgba(
  sepData: PageSeparationData,
  plates: PlateInfo[],
  geometry: PageGeometry,
  ruleConfig: PreflightRuleConfig,
): Uint8ClampedArray {
  const { width, height } = sepData;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const artworkChannels = getArtworkChannels(sepData, plates);
  if (artworkChannels.length === 0) return rgba;

  const { bounds } = getInspectionPixelBounds(sepData, geometry, ruleConfig);
  const limitRaw = (ruleConfig.maxTacPercent / 100) * 255;
  const warnRaw = limitRaw * 0.85;

  for (let y = bounds.y0; y <= bounds.y1; y += 1) {
    const rowOffset = y * width;
    for (let x = bounds.x0; x <= bounds.x1; x += 1) {
      const idx = rowOffset + x;
      let sumRaw = 0;
      for (let c = 0; c < artworkChannels.length; c += 1) {
        sumRaw += artworkChannels[c].data[idx];
      }
      if (sumRaw < warnRaw) continue;

      const dst = idx * 4;
      if (sumRaw > limitRaw) {
        const excess = Math.min(1, (sumRaw - limitRaw) / (255 * 0.8));
        rgba[dst] = 239;
        rgba[dst + 1] = Math.round(68 * (1 - excess));
        rgba[dst + 2] = Math.round(68 + 160 * excess);
        rgba[dst + 3] = Math.round(180 + 45 * excess);
      } else {
        rgba[dst] = 245;
        rgba[dst + 1] = 158;
        rgba[dst + 2] = 11;
        rgba[dst + 3] = 100;
      }
    }
  }

  return rgba;
}

/**
 * 網点異常 3 パターン（ハイライト飛び＝シアン、0% 落ち＝イエロー、シャドウ潰れ＝マゼンタ）の
 * オーバーレイ RGBA 画像を生成する。targetPlateId 指定時は単一版のみ表示。
 */
export function buildHalftoneOverlayRgba(
  sepData: PageSeparationData,
  plates: PlateInfo[],
  geometry: PageGeometry,
  ruleConfig: PreflightRuleConfig,
  targetPlateId?: string,
): Uint8ClampedArray {
  const { width, height } = sepData;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const artworkChannels = getArtworkChannels(sepData, plates, targetPlateId);
  if (artworkChannels.length === 0) return rgba;

  const { bounds } = getInspectionPixelBounds(sepData, geometry, ruleConfig);
  const minHlRaw = Math.max(1, Math.round((ruleConfig.minHighlightDotPercent / 100) * 255));
  const maxShRaw = Math.min(254, Math.round((ruleConfig.maxShadowDotPercent / 100) * 255));
  const edgeMinRaw = Math.max(2, Math.round(((ruleConfig.minHighlightDotPercent * 0.5) / 100) * 255));
  const edgeMaxRaw = Math.min(85, Math.round(((ruleConfig.minHighlightDotPercent + 10) / 100) * 255));

  for (const { data } of artworkChannels) {
    for (let y = bounds.y0; y <= bounds.y1; y += 1) {
      const rowOffset = y * width;
      for (let x = bounds.x0; x <= bounds.x1; x += 1) {
        const idx = rowOffset + x;
        const v = data[idx];
        if (v === 0 || v === 255) continue;

        const dst = idx * 4;
        if (isGradientHardEdgePixel(data, width, height, x, y, v, edgeMinRaw, edgeMaxRaw)) {
          rgba[dst] = 250;
          rgba[dst + 1] = 204;
          rgba[dst + 2] = 21;
          rgba[dst + 3] = 225;
        } else if (v >= 1 && v < minHlRaw) {
          let neighbors = 0;
          if (x > bounds.x0 && data[idx - 1] >= 1 && data[idx - 1] < minHlRaw) neighbors += 1;
          if (x < bounds.x1 && data[idx + 1] >= 1 && data[idx + 1] < minHlRaw) neighbors += 1;
          if (y > bounds.y0 && data[idx - width] >= 1 && data[idx - width] < minHlRaw) neighbors += 1;
          if (y < bounds.y1 && data[idx + width] >= 1 && data[idx + width] < minHlRaw) neighbors += 1;
          if (neighbors >= 2 && rgba[dst + 3] < 185) {
            rgba[dst] = 6;
            rgba[dst + 1] = 182;
            rgba[dst + 2] = 212;
            rgba[dst + 3] = 185;
          }
        } else if (v > maxShRaw && v <= 254) {
          let neighbors = 0;
          if (x > bounds.x0 && data[idx - 1] > maxShRaw && data[idx - 1] <= 254) neighbors += 1;
          if (x < bounds.x1 && data[idx + 1] > maxShRaw && data[idx + 1] <= 254) neighbors += 1;
          if (y > bounds.y0 && data[idx - width] > maxShRaw && data[idx - width] <= 254) neighbors += 1;
          if (y < bounds.y1 && data[idx + width] > maxShRaw && data[idx + width] <= 254) neighbors += 1;
          if (neighbors >= 2 && rgba[dst + 3] < 185) {
            rgba[dst] = 236;
            rgba[dst + 1] = 72;
            rgba[dst + 2] = 153;
            rgba[dst + 3] = 185;
          }
        }
      }
    }
  }

  return rgba;
}

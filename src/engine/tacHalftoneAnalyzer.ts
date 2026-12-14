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

const MIN_TAC_OVER_PIXELS = 4;
const MIN_HALFTONE_CLUSTER_PIXELS = 8;
const MIN_HARD_EDGE_PIXELS = 6;
const BASE_DPI_FOR_EDGE_SCAN = 150;
const MAX_GRADIENT_RISE_DELTA_RAW = 110;

interface PixelBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface PixelBboxTracker {
  count: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  add(x: number, y: number): void;
  toPtBox(ptPerPxX: number, ptPerPxY: number): BoxRectPt;
}

function createPixelBboxTracker(width: number, height: number): PixelBboxTracker {
  return {
    count: 0,
    minX: width,
    minY: height,
    maxX: 0,
    maxY: 0,
    add(x: number, y: number) {
      this.count += 1;
      if (x < this.minX) this.minX = x;
      if (y < this.minY) this.minY = y;
      if (x > this.maxX) this.maxX = x;
      if (y > this.maxY) this.maxY = y;
    },
    toPtBox(ptPerPxX: number, ptPerPxY: number): BoxRectPt {
      return {
        x0: this.minX * ptPerPxX,
        y0: this.minY * ptPerPxY,
        x1: (this.maxX + 1) * ptPerPxX,
        y1: (this.maxY + 1) * ptPerPxY,
      };
    },
  };
}

interface HalftoneRawThresholds {
  minHlRaw: number;
  maxShRaw: number;
  edgeMinRaw: number;
  edgeMaxRaw: number;
  edgeScanStep: number;
  edgeScanMaxDist: number;
}

function computeHalftoneThresholds(
  ruleConfig: PreflightRuleConfig,
  effectiveDpi: number,
): HalftoneRawThresholds {
  const dpiScale = Math.max(0.5, effectiveDpi / BASE_DPI_FOR_EDGE_SCAN);
  return {
    minHlRaw: Math.max(1, Math.round((ruleConfig.minHighlightDotPercent / 100) * 255)),
    maxShRaw: Math.min(254, Math.round((ruleConfig.maxShadowDotPercent / 100) * 255)),
    edgeMinRaw: Math.max(2, Math.round(((ruleConfig.minHighlightDotPercent * 0.5) / 100) * 255)),
    edgeMaxRaw: Math.min(85, Math.round(((ruleConfig.minHighlightDotPercent + 10) / 100) * 255)),
    edgeScanStep: Math.max(2, Math.round(2 * dpiScale)),
    edgeScanMaxDist: Math.max(16, Math.round(24 * dpiScale)),
  };
}

function computeTacLimitRaw(ruleConfig: PreflightRuleConfig): {
  limitRaw: number;
  warnRaw: number;
} {
  // 解析判定とヒートマップ可視化で完全に同一の閾値式を使用する
  const limitRaw = ((ruleConfig.maxTacPercent + 0.5) / 100) * 255;
  const warnRaw = (ruleConfig.maxTacPercent * 0.85 * 255) / 100;
  return { limitRaw, warnRaw };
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

function getArtworkChannels(
  sepData: PageSeparationData,
  plates: PlateInfo[],
  targetPlateId?: string | null,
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

function countFourNeighborsInRange(
  data: Uint8Array,
  width: number,
  bounds: PixelBounds,
  x: number,
  y: number,
  idx: number,
  minInclusive: number,
  maxInclusive: number,
): number {
  let neighbors = 0;
  if (x > bounds.x0 && data[idx - 1] >= minInclusive && data[idx - 1] <= maxInclusive) {
    neighbors += 1;
  }
  if (x < bounds.x1 && data[idx + 1] >= minInclusive && data[idx + 1] <= maxInclusive) {
    neighbors += 1;
  }
  if (y > bounds.y0 && data[idx - width] >= minInclusive && data[idx - width] <= maxInclusive) {
    neighbors += 1;
  }
  if (y < bounds.y1 && data[idx + width] >= minInclusive && data[idx + width] <= maxInclusive) {
    neighbors += 1;
  }
  return neighbors;
}

const EIGHT_DIRS: ReadonlyArray<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, -1],
  [1, -1],
  [-1, 1],
];

/**
 * 8 方向のいずれかで 0% 空白に接し、逆方向の内側に向けて 2 段階以上の連続階調上昇がある
 * 「グラデーション 0% 落ち（ハードエッジ）」境界ピクセルかを判定する（DPI スケーリング対応）。
 */
function isGradientHardEdgePixel(
  data: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  val: number,
  thresholds: HalftoneRawThresholds,
): boolean {
  if (val < thresholds.edgeMinRaw || val > thresholds.edgeMaxRaw) return false;

  for (const [dx, dy] of EIGHT_DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (data[ny * width + nx] !== 0) continue;

    let riseSteps = 0;
    let prev = val;
    for (
      let dist = thresholds.edgeScanStep;
      dist <= thresholds.edgeScanMaxDist;
      dist += thresholds.edgeScanStep
    ) {
      const ix = x - dx * dist;
      const iy = y - dy * dist;
      if (ix < 0 || iy < 0 || ix >= width || iy >= height) break;
      const iv = data[iy * width + ix];
      if (iv === 0) break;
      if (iv > prev + 1 && iv - val <= MAX_GRADIENT_RISE_DELTA_RAW) {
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

  // 1. 総インキ量（TAC）超過解析
  const tacSeverity = resolveRuleSeverity(ruleConfig, 'tacExceeded');
  if (tacSeverity) {
    const { limitRaw } = computeTacLimitRaw(ruleConfig);
    const tacBox = createPixelBboxTracker(width, height);
    let maxTacRaw = 0;

    for (let y = bounds.y0; y <= bounds.y1; y += 1) {
      const rowOffset = y * width;
      for (let x = bounds.x0; x <= bounds.x1; x += 1) {
        const idx = rowOffset + x;
        let sumRaw = 0;
        for (let c = 0; c < artworkChannels.length; c += 1) {
          sumRaw += artworkChannels[c].data[idx];
        }
        if (sumRaw > maxTacRaw) maxTacRaw = sumRaw;
        if (sumRaw > limitRaw) {
          tacBox.add(x, y);
        }
      }
    }

    if (tacBox.count >= MIN_TAC_OVER_PIXELS) {
      const maxTacPercent = Math.round((maxTacRaw / 255) * 1000) / 10;
      const areaPercent = (tacBox.count / areaPixelCount) * 100;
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
        bboxPt: tacBox.toPtBox(ptPerPxX, ptPerPxY),
      });
    }
  }

  // 2. 分版ごとの網点異常 3 パターン解析
  const hlSeverity = resolveRuleSeverity(ruleConfig, 'highlightDotTooLow');
  const edgeSeverity = resolveRuleSeverity(ruleConfig, 'gradientHardEdge');
  const shSeverity = resolveRuleSeverity(ruleConfig, 'shadowDotTooHigh');
  const thresholds = computeHalftoneThresholds(ruleConfig, sepData.effectiveDpi);

  for (const { plate, data } of artworkChannels) {
    const hlBox = createPixelBboxTracker(width, height);
    let hlMinRaw = 255;

    const edgeBox = createPixelBboxTracker(width, height);
    let edgeMinRaw = 255;

    const shBox = createPixelBboxTracker(width, height);
    let shMaxRaw = 0;

    for (let y = bounds.y0; y <= bounds.y1; y += 1) {
      const rowOffset = y * width;
      for (let x = bounds.x0; x <= bounds.x1; x += 1) {
        const idx = rowOffset + x;
        const v = data[idx];
        if (v === 0 || v === 255) continue;

        if (hlSeverity && v >= 1 && v < thresholds.minHlRaw) {
          if (
            countFourNeighborsInRange(data, width, bounds, x, y, idx, 1, thresholds.minHlRaw - 1) >=
            2
          ) {
            hlBox.add(x, y);
            if (v < hlMinRaw) hlMinRaw = v;
          }
        }

        if (edgeSeverity && isGradientHardEdgePixel(data, width, height, x, y, v, thresholds)) {
          edgeBox.add(x, y);
          if (v < edgeMinRaw) edgeMinRaw = v;
        }

        if (shSeverity && v > thresholds.maxShRaw && v <= 254) {
          if (
            countFourNeighborsInRange(data, width, bounds, x, y, idx, thresholds.maxShRaw + 1, 254) >=
            2
          ) {
            shBox.add(x, y);
            if (v > shMaxRaw) shMaxRaw = v;
          }
        }
      }
    }

    if (hlSeverity && hlBox.count >= MIN_HALFTONE_CLUSTER_PIXELS) {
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
        bboxPt: hlBox.toPtBox(ptPerPxX, ptPerPxY),
      });
    }

    if (edgeSeverity && edgeBox.count >= MIN_HARD_EDGE_PIXELS) {
      const edgePct = Math.round((edgeMinRaw / 255) * 1000) / 10;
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
        bboxPt: edgeBox.toPtBox(ptPerPxX, ptPerPxY),
      });
    }

    if (shSeverity && shBox.count >= MIN_HALFTONE_CLUSTER_PIXELS) {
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
        bboxPt: shBox.toPtBox(ptPerPxX, ptPerPxY),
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
  geometry: PageGeometry,
  plates: PlateInfo[],
  ruleConfig: PreflightRuleConfig,
): Uint8ClampedArray {
  const { width, height } = sepData;
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (!resolveRuleSeverity(ruleConfig, 'tacExceeded')) return rgba;

  const artworkChannels = getArtworkChannels(sepData, plates);
  if (artworkChannels.length === 0) return rgba;

  const { bounds } = getInspectionPixelBounds(sepData, geometry, ruleConfig);
  const { limitRaw, warnRaw } = computeTacLimitRaw(ruleConfig);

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
 * オーバーレイ RGBA 画像を生成する。重要度が OFF のルールは描画しない。
 */
export function buildHalftoneOverlayRgba(
  sepData: PageSeparationData,
  geometry: PageGeometry,
  plates: PlateInfo[],
  ruleConfig: PreflightRuleConfig,
  targetPlateId?: string | null,
): Uint8ClampedArray {
  const { width, height } = sepData;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const artworkChannels = getArtworkChannels(sepData, plates, targetPlateId);
  if (artworkChannels.length === 0) return rgba;

  const showHl = resolveRuleSeverity(ruleConfig, 'highlightDotTooLow') !== null;
  const showEdge = resolveRuleSeverity(ruleConfig, 'gradientHardEdge') !== null;
  const showSh = resolveRuleSeverity(ruleConfig, 'shadowDotTooHigh') !== null;
  if (!showHl && !showEdge && !showSh) return rgba;

  const { bounds } = getInspectionPixelBounds(sepData, geometry, ruleConfig);
  const thresholds = computeHalftoneThresholds(ruleConfig, sepData.effectiveDpi);

  for (const { data } of artworkChannels) {
    for (let y = bounds.y0; y <= bounds.y1; y += 1) {
      const rowOffset = y * width;
      for (let x = bounds.x0; x <= bounds.x1; x += 1) {
        const idx = rowOffset + x;
        const v = data[idx];
        if (v === 0 || v === 255) continue;

        const dst = idx * 4;
        if (showEdge && isGradientHardEdgePixel(data, width, height, x, y, v, thresholds)) {
          rgba[dst] = 250;
          rgba[dst + 1] = 204;
          rgba[dst + 2] = 21;
          rgba[dst + 3] = 225;
        } else if (showHl && v >= 1 && v < thresholds.minHlRaw) {
          if (
            countFourNeighborsInRange(data, width, bounds, x, y, idx, 1, thresholds.minHlRaw - 1) >=
              2 &&
            rgba[dst + 3] < 185
          ) {
            rgba[dst] = 6;
            rgba[dst + 1] = 182;
            rgba[dst + 2] = 212;
            rgba[dst + 3] = 185;
          }
        } else if (showSh && v > thresholds.maxShRaw && v <= 254) {
          if (
            countFourNeighborsInRange(data, width, bounds, x, y, idx, thresholds.maxShRaw + 1, 254) >=
              2 &&
            rgba[dst + 3] < 185
          ) {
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

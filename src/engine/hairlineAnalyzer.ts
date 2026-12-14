import mupdf, { ColorSpace, Matrix, PDFPage, Path, Rect, StrokeState } from 'mupdf';
import { computeInspectionAreaPt, intersectsBox } from './inspectionArea';
import {
  isSpecialLayerPlateRole,
  matchesAnyPlateKeyword,
  parseSpotNamesFromColorSpaceName,
} from './plateClassifier';
import { resolveRuleSeverity } from './profiles';
import {
  BoxRectPt,
  PageGeometry,
  PlateInfo,
  PlateRole,
  PreflightIssue,
  PreflightRuleConfig,
} from './types';

const MM_PER_PT = 25.4 / 72;
const MAX_ISSUES_PER_RULE = 25;

function normalizeRect(rect: Rect, mediaRect: Rect): BoxRectPt {
  const [mx0, my0] = mediaRect;
  return {
    x0: Math.min(rect[0], rect[2]) - mx0,
    y0: Math.min(rect[1], rect[3]) - my0,
    x1: Math.max(rect[0], rect[2]) - mx0,
    y1: Math.max(rect[1], rect[3]) - my0,
  };
}

function isReversePaintColor(
  cs: ColorSpace | null,
  color: number[],
  whiteKeywords: string[],
): boolean {
  if (!cs) return false;
  if (cs.isCMYK() && color.length >= 4) {
    return color[0] < 0.01 && color[1] < 0.01 && color[2] < 0.01 && color[3] < 0.01;
  }
  if (cs.isGray() && color.length >= 1) {
    return color[0] > 0.98;
  }
  if (cs.isRGB() && color.length >= 3) {
    return color[0] > 0.98 && color[1] > 0.98 && color[2] > 0.98;
  }
  const spots = parseSpotNamesFromColorSpaceName(cs.getName());
  if (spots.length === 1 && matchesAnyPlateKeyword(spots, whiteKeywords)) {
    return true;
  }
  return false;
}

function transformPoint(ctm: Matrix, x: number, y: number): [number, number] {
  return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
}

interface SubpathMetrics {
  estimatedWidthMm: number;
  maxDimMm: number;
  bboxPt: BoxRectPt;
}

/**
 * 塗りつぶし閉パス（アウトライン化済み文字や細い塗り罫線）の各サブパスから
 * 水力等価幅 (2 * Area / Perimeter) および短辺寸法を計測し、極細画線を特定する。
 */
function measureFilledSubpaths(
  path: Path,
  ctm: Matrix,
  mediaRect: Rect,
): SubpathMetrics[] {
  const subpaths: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  let curX = 0;
  let curY = 0;

  const flush = () => {
    if (current.length >= 3) {
      subpaths.push(current);
    }
    current = [];
  };

  path.walk({
    moveTo(x, y) {
      flush();
      curX = x;
      curY = y;
      current.push(transformPoint(ctm, x, y));
    },
    lineTo(x, y) {
      curX = x;
      curY = y;
      current.push(transformPoint(ctm, x, y));
    },
    curveTo(x1, y1, x2, y2, x3, y3) {
      // 3 次ベジェ曲線を 4 分割サンプリングして面積・周囲長を近似
      const sx = curX;
      const sy = curY;
      for (let step = 1; step <= 4; step += 1) {
        const t = step / 4;
        const u = 1 - t;
        const bx =
          u * u * u * sx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const by =
          u * u * u * sy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        current.push(transformPoint(ctm, bx, by));
      }
      curX = x3;
      curY = y3;
    },
    closePath() {
      flush();
    },
  });
  flush();

  const metrics: SubpathMetrics[] = [];
  for (const pts of subpaths) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let area2 = 0;
    let perimeterPt = 0;

    for (let i = 0; i < pts.length; i += 1) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      if (x1 < minX) minX = x1;
      if (y1 < minY) minY = y1;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
      area2 += x1 * y2 - x2 * y1;
      perimeterPt += Math.hypot(x2 - x1, y2 - y1);
    }

    const wMm = (maxX - minX) * MM_PER_PT;
    const hMm = (maxY - minY) * MM_PER_PT;
    const minDimMm = Math.min(wMm, hMm);
    const maxDimMm = Math.max(wMm, hMm);
    const areaMm2 = Math.abs(area2) * 0.5 * MM_PER_PT * MM_PER_PT;
    const perimeterMm = perimeterPt * MM_PER_PT;

    if (perimeterMm < 0.05 || areaMm2 <= 0) continue;

    // 細長図形およびアウトライン文字の画線太さ推定:
    // 長さ L, 幅 t の画線は Area ≈ L*t, Perimeter ≈ 2L なので 2*Area/Perimeter ≈ t
    const hydraulicWidthMm = (2 * areaMm2) / perimeterMm;
    const estimatedWidthMm = Math.min(minDimMm, hydraulicWidthMm);

    metrics.push({
      estimatedWidthMm,
      maxDimMm,
      bboxPt: normalizeRect([minX, minY, maxX, maxY], mediaRect),
    });
  }

  return metrics;
}

/**
 * 1 ページ分の最小線幅（ヘアライン・0pt 線）およびアウトライン化済み極細塗りパス／白抜き細線を検査する。
 */
export function analyzePageHairlinesAndThinPaths(
  page: PDFPage,
  geometry: PageGeometry,
  plates: PlateInfo[],
  ruleConfig: PreflightRuleConfig,
): PreflightIssue[] {
  const severity = resolveRuleSeverity(ruleConfig, 'hairlineStroke');
  if (!severity) return [];

  const mediaRect = page.getBounds('MediaBox');
  const inspectionAreaPt = computeInspectionAreaPt(geometry, ruleConfig);
  const pageNumber = geometry.pageNumber;

  const roleBySpotName = new Map<string, PlateRole>(plates.map((p) => [p.name, p.role]));
  const layerStack: string[] = [];

  const issues: PreflightIssue[] = [];
  const counts: Record<string, number> = {};
  let seq = 1;

  const pushIssue = (ruleId: PreflightIssue['ruleId'], issue: Omit<PreflightIssue, 'id'>) => {
    const count = counts[ruleId] ?? 0;
    if (count >= MAX_ISSUES_PER_RULE) return;
    counts[ruleId] = count + 1;
    issues.push({ ...issue, id: `p${pageNumber}-${ruleId}-${seq++}` });
  };

  const isExcludedNonArtwork = (cs: ColorSpace | null): boolean => {
    const activeLayers = layerStack.filter(Boolean);
    if (
      activeLayers.length > 0 &&
      matchesAnyPlateKeyword(activeLayers, ruleConfig.keywordRules.dieline)
    ) {
      return true;
    }
    if (!cs) return false;
    const spots = parseSpotNamesFromColorSpaceName(cs.getName());
    if (spots.length === 0) return false;
    // 抜き型・ニス版はヘアライン判定から除外（白版は白抜き対象のため除外しない）
    return spots.every((spotName) => {
      const role = roleBySpotName.get(spotName);
      return role !== undefined && role !== 'white' && isSpecialLayerPlateRole(role);
    });
  };

  const device = new mupdf.Device({
    beginLayer(name) {
      layerStack.push(name ?? '');
    },
    endLayer() {
      layerStack.pop();
    },
    strokePath(path, stroke, ctm, colorspace, color) {
      if (isExcludedNonArtwork(colorspace)) return;

      const rawBounds = path.getBounds(stroke, ctm);
      const bboxPt = normalizeRect(rawBounds, mediaRect);
      if (!intersectsBox(bboxPt, inspectionAreaPt)) return;

      const rawWidthPt = stroke.getLineWidth();
      const isReverse = isReversePaintColor(colorspace, color, ruleConfig.keywordRules.white);
      const thresholdMm = isReverse
        ? ruleConfig.minReverseLineWidthMm
        : ruleConfig.minLineWidthMm;

      if (rawWidthPt <= 0.0001) {
        pushIssue(isReverse ? 'reverse-hairline-stroke' : 'hairline-stroke', {
          ruleId: isReverse ? 'reverse-hairline-stroke' : 'hairline-stroke',
          pageNumber,
          severity,
          category: 'hairline',
          title: '線幅 0（デバイス依存ヘアライン）が検出されました',
          detail:
            '線幅 0 pt が指定されています。出力機器の最小 1 ドットで印刷されるため、製版・印刷時に確実に消失・かすれを起こします。',
          measuredValue: '0.00 mm (0 pt ヘアライン)',
          thresholdValue: `${thresholdMm.toFixed(2)} mm 以上`,
          recommendation: `線幅を ${thresholdMm.toFixed(2)} mm 以上へ太く設定してください。`,
          bboxPt,
        });
        return;
      }

      const scaleX = Math.hypot(ctm[0], ctm[1]);
      const scaleY = Math.hypot(ctm[2], ctm[3]);
      const effectiveScale = Math.min(scaleX, scaleY);
      const widthMm = rawWidthPt * effectiveScale * MM_PER_PT;

      if (widthMm + 0.001 < thresholdMm) {
        const ruleId = isReverse ? 'reverse-hairline-stroke' : 'hairline-stroke';
        pushIssue(ruleId, {
          ruleId,
          pageNumber,
          severity,
          category: 'hairline',
          title: isReverse
            ? `白抜き細線の幅が基準未満です（${widthMm.toFixed(2)} mm）`
            : `線幅が最小基準未満です（${widthMm.toFixed(2)} mm）`,
          detail: isReverse
            ? `白抜きストロークの実寸幅が ${widthMm.toFixed(2)} mm です（基準 ${thresholdMm.toFixed(2)} mm 以上）。インキ太りによる線潰れリスクがあります。`
            : `ストロークの実寸線幅が ${widthMm.toFixed(2)} mm です（基準 ${thresholdMm.toFixed(2)} mm 以上）。かすれ・版飛びのリスクがあります。`,
          measuredValue: `${widthMm.toFixed(2)} mm`,
          thresholdValue: `${thresholdMm.toFixed(2)} mm 以上`,
          recommendation: `印刷方式の適性に合わせて線幅を ${thresholdMm.toFixed(2)} mm 以上へ太くしてください。`,
          bboxPt,
        });
      }
    },
    fillPath(path, _evenOdd, ctm, colorspace, color) {
      if (isExcludedNonArtwork(colorspace)) return;

      const rawBounds = path.getBounds(null as unknown as StrokeState, ctm);
      const outerBoxPt = normalizeRect(rawBounds, mediaRect);
      if (!intersectsBox(outerBoxPt, inspectionAreaPt)) return;

      const isReverse = isReversePaintColor(colorspace, color, ruleConfig.keywordRules.white);
      const thresholdMm = isReverse
        ? ruleConfig.minReverseLineWidthMm
        : ruleConfig.minLineWidthMm;

      const subpaths = measureFilledSubpaths(path, ctm, mediaRect);
      for (const sp of subpaths) {
        if (!intersectsBox(sp.bboxPt, inspectionAreaPt)) continue;
        // 意味のある長さ（0.4mm 以上）を持ち、推定画線幅が基準未満の極細塗りパスを検出
        if (sp.maxDimMm >= 0.4 && sp.estimatedWidthMm > 0.005 && sp.estimatedWidthMm + 0.001 < thresholdMm) {
          const ruleId = isReverse ? 'outlined-reverse-thin-path' : 'outlined-thin-path';
          pushIssue(ruleId, {
            ruleId,
            pageNumber,
            severity,
            category: 'hairline',
            title: isReverse
              ? `アウトライン済み極細白抜きパスを検出しました（約 ${sp.estimatedWidthMm.toFixed(2)} mm）`
              : `アウトライン済み極細パスを検出しました（約 ${sp.estimatedWidthMm.toFixed(2)} mm）`,
            detail: isReverse
              ? `塗りパス（白抜き文字・白抜き細線相当）の推定幅が約 ${sp.estimatedWidthMm.toFixed(2)} mm です。印刷時の潰れリスクがあります。`
              : `塗りパス（アウトライン済み文字・極細図形相当）の推定幅が約 ${sp.estimatedWidthMm.toFixed(2)} mm です。かすれ・欠けのリスクがあります。`,
            measuredValue: `約 ${sp.estimatedWidthMm.toFixed(2)} mm`,
            thresholdValue: `${thresholdMm.toFixed(2)} mm 以上`,
            recommendation: isReverse
              ? `白抜き文字や白抜き罫線の太さを ${thresholdMm.toFixed(2)} mm 以上に広げるか、書体ウェイトを太くしてください。`
              : `アウトライン済み文字のウェイトを太くするか、パス幅を ${thresholdMm.toFixed(2)} mm 以上へ調整してください。`,
            bboxPt: sp.bboxPt,
          });
          // 1 つの fillPath 内の複数サブパスで同一文字が何十件も出ないよう代表 1 件に集約
          break;
        }
      }
    },
  });

  try {
    page.run(device, mupdf.Matrix.identity);
  } finally {
    device.close();
    device.destroy();
  }

  return issues;
}

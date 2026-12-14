import { BoxRectPt, PageGeometry, PreflightRuleConfig } from './types';

const PT_PER_MM = 72 / 25.4;

/**
 * 印刷適性チェックの対象エリア（TrimBox＋塗り足し）を MediaBox 原点基準（pt）で算出する。
 * BleedBox が定義されていれば BleedBox を採用し、未定義時は TrimBox をプロファイル指定の塗り足し幅だけ拡張する。
 */
export function computeInspectionAreaPt(
  geometry: PageGeometry,
  ruleConfig: PreflightRuleConfig,
): BoxRectPt {
  if (geometry.hasBleedBox) {
    return { ...geometry.bleedBoxPt };
  }
  const padPt = Math.max(0, ruleConfig.minBleedMm) * PT_PER_MM;
  return {
    x0: Math.max(geometry.mediaBoxPt.x0, geometry.trimBoxPt.x0 - padPt),
    y0: Math.max(geometry.mediaBoxPt.y0, geometry.trimBoxPt.y0 - padPt),
    x1: Math.min(geometry.mediaBoxPt.x1, geometry.trimBoxPt.x1 + padPt),
    y1: Math.min(geometry.mediaBoxPt.y1, geometry.trimBoxPt.y1 + padPt),
  };
}

/**
 * 2 つの矩形（pt）が交差または接しているかを判定する。
 */
export function intersectsBox(a: BoxRectPt, b: BoxRectPt): boolean {
  return a.x1 >= b.x0 && a.x0 <= b.x1 && a.y1 >= b.y0 && a.y0 <= b.y1;
}

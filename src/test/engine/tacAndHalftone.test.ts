import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_PROFILES,
  buildHalftoneOverlayRgba,
  buildTacHeatmapRgba,
  inspectDocument,
  renderPageSeparations,
} from '../../engine/preflightEngine';
import {
  createSpotHighlightDotPdf,
  createTacAndHalftoneIssuesPdf,
  createWhiteOverlapSafeTacPdf,
} from '../fixtures/tacHalftoneFixtures';
import { mmToPt } from '../fixtures/syntheticPdf';

describe('チケット 07: 総インキ量 (TAC) ・網点異常 3 種・ヒートマップ＆300 DPI', () => {
  it('TAC 超過（350%）・ハイライト飛び（Cyan 2%）・0% 落ちハードエッジ（Magenta）・シャドウ潰れ（Black 97%）を座標付きで検出する', async () => {
    const bytes = createTacAndHalftoneIssuesPdf();
    const flexoFilm = BUILT_IN_PROFILES.find((p) => p.printMethod === 'flexo-film')!;
    const result = await inspectDocument({
      fileName: 'tac-halftone.pdf',
      bytes,
      ruleConfig: flexoFilm.rules,
    });

    const ruleIds = result.issues.map((i) => i.ruleId);

    // 1. TAC 超過（350% > 260%）: 20..45mm, 20..45mm（MuPDF 上下反転のため y は 75..100mm）
    expect(ruleIds).toContain('tac-exceeded');
    const tacIssue = result.issues.find((i) => i.ruleId === 'tac-exceeded')!;
    expect(tacIssue.bboxPt).toBeDefined();
    expect(tacIssue.bboxPt!.x0).toBeGreaterThan(mmToPt(18));
    expect(tacIssue.bboxPt!.x1).toBeLessThan(mmToPt(47));
    expect(tacIssue.measuredValue).toMatch(/3[45]\d/);

    // 2. ハイライト飛び（Cyan 2% < 3%）
    expect(ruleIds).toContain('highlight-dot-too-low');
    const hlIssue = result.issues.find(
      (i) => i.ruleId === 'highlight-dot-too-low' && i.detail.includes('Cyan'),
    );
    expect(hlIssue?.bboxPt).toBeDefined();

    // 3. グラデーション 0% 落ちハードエッジ（Magenta）
    expect(ruleIds).toContain('gradient-hard-edge');
    const edgeIssue = result.issues.find(
      (i) => i.ruleId === 'gradient-hard-edge' && i.detail.includes('Magenta'),
    );
    expect(edgeIssue?.bboxPt).toBeDefined();

    // 4. シャドウ潰れ（Black 97% > 95%）
    expect(ruleIds).toContain('shadow-dot-too-high');
    const shIssue = result.issues.find(
      (i) => i.ruleId === 'shadow-dot-too-high' && i.detail.includes('Black'),
    );
    expect(shIssue?.bboxPt).toBeDefined();
  });

  it('白版 100% が絵柄 240% に重なっていても、白版が TAC から除外され誤検知ゼロになる', async () => {
    const bytes = createWhiteOverlapSafeTacPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'white-safe-tac.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    expect(result.issues.some((i) => i.ruleId === 'tac-exceeded')).toBe(false);
    expect(result.issues.some((i) => i.category === 'halftone')).toBe(false);
  });

  it('TAC ヒートマップと網点異常オーバーレイが異常領域にカラーを描画し、300 DPI 高精細再レンダリングも正常に動作する', async () => {
    const bytes = createTacAndHalftoneIssuesPdf();
    const flexoFilm = BUILT_IN_PROFILES.find((p) => p.printMethod === 'flexo-film')!;
    const result = await inspectDocument({
      fileName: 'tac-halftone.pdf',
      bytes,
      ruleConfig: flexoFilm.rules,
    });

    const sep300 = await renderPageSeparations(bytes, 0, result.plates, { targetDpi: 300 });
    expect(sep300.effectiveDpi).toBeCloseTo(300, 1);

    const tacOverlay = buildTacHeatmapRgba(sep300, result.pages[0], result.plates, flexoFilm.rules);
    expect(tacOverlay.length).toBe(sep300.width * sep300.height * 4);
    // 超過領域に赤系オーバーレイピクセルが存在すること
    let redHotPixels = 0;
    for (let i = 0; i < tacOverlay.length; i += 4) {
      if (tacOverlay[i] > 200 && tacOverlay[i + 3] > 120) redHotPixels += 1;
    }
    expect(redHotPixels).toBeGreaterThan(100);

    const halftoneOverlay = buildHalftoneOverlayRgba(
      sep300,
      result.pages[0],
      result.plates,
      flexoFilm.rules,
    );
    let highlightedPixels = 0;
    for (let i = 0; i < halftoneOverlay.length; i += 4) {
      if (halftoneOverlay[i + 3] > 100) highlightedPixels += 1;
    }
    expect(highlightedPixels).toBeGreaterThan(100);
  });

  it('絵柄特色版（PANTONE 485 C 2%）のハイライト飛びを検出し、300 DPI 高精細再検査オプションでも正常に解析できる', async () => {
    const bytes = createSpotHighlightDotPdf();
    const flexoFilm = BUILT_IN_PROFILES.find((p) => p.printMethod === 'flexo-film')!;
    const result = await inspectDocument(
      {
        fileName: 'spot-highlight.pdf',
        bytes,
        ruleConfig: flexoFilm.rules,
      },
      {
        highResPageIndex: 0,
        targetDpi: 300,
      },
    );

    const spotHl = result.issues.find(
      (i) => i.ruleId === 'highlight-dot-too-low' && i.detail.includes('PANTONE 485 C'),
    );
    expect(spotHl).toBeDefined();
    expect(spotHl?.bboxPt).toBeDefined();
    expect(spotHl!.bboxPt!.x0).toBeGreaterThan(mmToPt(23));
    expect(spotHl!.bboxPt!.x1).toBeLessThan(mmToPt(57));
  });
});

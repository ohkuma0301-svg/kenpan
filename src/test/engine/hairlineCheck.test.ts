import { describe, expect, it } from 'vitest';
import { BUILT_IN_PROFILES, inspectDocument } from '../../engine/preflightEngine';
import {
  createCleanThickLinesPdf,
  createHairlineAndOutlinedTextPdf,
  createScaledAndCompoundGlyphPdf,
} from '../fixtures/hairlineFixtures';
import { mmToPt } from '../fixtures/syntheticPdf';

describe('チケット 06: 最小線幅（ヘアライン）＆アウトライン化済み文字の細線・白抜き潰れチェック', () => {
  it('0pt 線・極細正線・極細白抜き線・アウトライン化済み極細塗りパス・極細白抜き塗りパスを検出し、トンボや抜き型は誤検知しない', async () => {
    const bytes = createHairlineAndOutlinedTextPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'hairline-test.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    const hairlineIssues = result.issues.filter((i) => i.category === 'hairline');
    expect(hairlineIssues.length).toBeGreaterThanOrEqual(4);

    // 1. 0pt ヘアライン検出
    expect(hairlineIssues.some((i) => i.measuredValue?.includes('0.00 mm'))).toBe(true);
    // 2. 0.10mm 正線ストローク検出
    expect(
      hairlineIssues.some(
        (i) => i.ruleId === 'hairline-stroke' && i.measuredValue?.includes('0.10 mm'),
      ),
    ).toBe(true);
    // 3. 0.18mm 白抜きストローク検出（グラビア白抜き基準 0.25mm 未満）
    expect(
      hairlineIssues.some(
        (i) => i.ruleId === 'reverse-hairline-stroke' && i.measuredValue?.includes('0.18 mm'),
      ),
    ).toBe(true);
    // 4. アウトライン済み極細塗りパス＆白抜き塗りパス検出
    expect(hairlineIssues.some((i) => i.ruleId === 'outlined-thin-path')).toBe(true);
    expect(hairlineIssues.some((i) => i.ruleId === 'outlined-reverse-thin-path')).toBe(true);

    // すべての指摘に座標が付与され、トンボ（0.05mm・エリア外）や抜き型（0.05mm・Dieline）が誤検知されていないこと
    for (const issue of hairlineIssues) {
      expect(issue.bboxPt).toBeDefined();
      expect(issue.measuredValue).not.toContain('0.05 mm');
    }
  });

  it('プロファイルの最小線幅閾値（オフセット 0.08mm vs 段ボール 0.50mm）に追従して判定が切り替わる', async () => {
    const bytes = createHairlineAndOutlinedTextPdf();
    const offset = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;
    const corrugated = BUILT_IN_PROFILES.find((p) => p.printMethod === 'flexo-corrugated')!;

    // オフセット（正線 0.08mm 基準）では 0.10mm 正線ストロークは引っかからない
    const offsetRes = await inspectDocument({
      fileName: 'hairline-test.pdf',
      bytes,
      ruleConfig: offset.rules,
    });
    expect(
      offsetRes.issues.some(
        (i) => i.ruleId === 'hairline-stroke' && i.measuredValue?.includes('0.10 mm'),
      ),
    ).toBe(false);

    // 段ボール（正線 0.50mm 基準）では 0.10mm 正線は確実に NG になる
    const corrRes = await inspectDocument({
      fileName: 'hairline-test.pdf',
      bytes,
      ruleConfig: corrugated.rules,
    });
    expect(
      corrRes.issues.some(
        (i) => i.ruleId === 'hairline-stroke' && i.measuredValue?.includes('0.10 mm'),
      ),
    ).toBe(true);
  });

  it('正常な太線（0.6mm）と太い図形（30×30mm）のみのデータでは細線・潰れ誤検知が 0 件になる', async () => {
    const bytes = createCleanThickLinesPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'clean-thick.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    expect(result.issues.filter((i) => i.category === 'hairline')).toHaveLength(0);
  });

  it('cm スケール変換行列がかかった実寸 0.10mm ストロークと中抜き複合パス（「口」文字）を実寸計算・座標付きで検出する', async () => {
    const bytes = createScaledAndCompoundGlyphPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'scaled-compound.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    // 1. cm 0.5倍 × 0.20mm = 実寸 0.10mm ストローク
    const scaledStroke = result.issues.find(
      (i) => i.ruleId === 'hairline-stroke' && i.measuredValue?.includes('0.10 mm'),
    );
    expect(scaledStroke).toBeDefined();
    expect(scaledStroke?.bboxPt).toBeDefined();
    expect(scaledStroke!.bboxPt!.x0).toBeGreaterThan(mmToPt(18));
    expect(scaledStroke!.bboxPt!.x1).toBeLessThan(mmToPt(42));

    // 2. 中抜き複合パス（「口」文字、画線幅 0.10mm < グラビア基準 0.15mm）
    const compoundGlyph = result.issues.find((i) => i.ruleId === 'outlined-thin-path');
    expect(compoundGlyph).toBeDefined();
    expect(compoundGlyph?.bboxPt).toBeDefined();
    expect(compoundGlyph!.bboxPt!.x0).toBeGreaterThan(mmToPt(48));
    expect(compoundGlyph!.bboxPt!.x1).toBeLessThan(mmToPt(53));
  });
});

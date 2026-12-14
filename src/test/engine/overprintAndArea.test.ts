import { describe, expect, it } from 'vitest';
import { BUILT_IN_PROFILES, inspectDocument } from '../../engine/preflightEngine';
import {
  createAdvancedOverprintEdgePdf,
  createCustomSpotLinePdf,
  createOutsideTrimOnlyIssuesPdf,
  createOverprintIssuesPdf,
} from '../fixtures/overprintFixtures';

describe('チケット 05: 検査エリア限定・抜き型・白版・オーバープリント適性チェック', () => {
  it('TrimBox＋塗り足しの外側に配置されたトンボ・メモ（RGB・極小文字・低解像度画像）を絵柄 NG/警告として誤検知しない', async () => {
    const bytes = createOutsideTrimOnlyIssuesPdf();
    const result = await inspectDocument({ fileName: 'slug-outside.pdf', bytes });

    const ruleIds = result.issues.map((i) => i.ruleId);
    expect(ruleIds).not.toContain('rgb-color-used');
    expect(ruleIds).not.toContain('font-not-outlined');
    expect(ruleIds).not.toContain('text-too-small');
    expect(ruleIds).not.toContain('image-low-dpi');
    expect(result.summary.errorCount).toBe(0);
    expect(result.summary.warningCount).toBe(0);
  });

  it('抜き型 OP 漏れ・白版ノックアウト不備・スミ 100% OP 漏れ・リッチブラック小文字/細線をすべて座標付きで検出する', async () => {
    const bytes = createOverprintIssuesPdf({ fixOverprint: false });
    const offsetProfile = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;
    const result = await inspectDocument({
      fileName: 'op-issues.pdf',
      bytes,
      ruleConfig: offsetProfile.rules,
    });

    const ruleIds = result.issues.map((i) => i.ruleId);
    expect(ruleIds).toContain('dieline-overprint-off');
    expect(ruleIds).toContain('white-knockout-risk');
    expect(ruleIds).toContain('black-overprint-off');
    expect(ruleIds).toContain('rich-black-small-object');

    for (const targetRule of [
      'dieline-overprint-off',
      'white-knockout-risk',
      'black-overprint-off',
      'rich-black-small-object',
    ]) {
      const issue = result.issues.find((i) => i.ruleId === targetRule);
      expect(issue?.bboxPt).toBeDefined();
    }

    // オフセット標準ではスミ OP 漏れは error
    const blackOp = result.issues.find((i) => i.ruleId === 'black-overprint-off');
    expect(blackOp?.severity).toBe('error');
  });

  it('抜き型・白版・スミ 100% に適切にオーバープリント ON が設定されたデータでは OP 系指摘が出ない', async () => {
    const bytes = createOverprintIssuesPdf({ fixOverprint: true });
    const result = await inspectDocument({ fileName: 'op-clean.pdf', bytes });

    const ruleIds = result.issues.map((i) => i.ruleId);
    expect(ruleIds).not.toContain('dieline-overprint-off');
    expect(ruleIds).not.toContain('white-knockout-risk');
    expect(ruleIds).not.toContain('black-overprint-off');
    expect(ruleIds).not.toContain('rich-black-small-object');
  });

  it('手動で版の役割を「抜き型」や「白版」へ変更すると専用チェックが即座に適用される', async () => {
    const bytes = createCustomSpotLinePdf();

    // 初期状態は通常特色扱い → 抜き型・白版チェックは発火しない
    const asSpot = await inspectDocument({ fileName: 'custom-spot.pdf', bytes });
    expect(asSpot.issues.some((i) => i.ruleId === 'dieline-overprint-off')).toBe(false);
    expect(asSpot.issues.some((i) => i.ruleId === 'white-knockout-risk')).toBe(false);

    // 手動で dieline に変更 → 抜き型 OP 漏れが即座に発火し印刷対象版数から除外される
    const asDieline = await inspectDocument({
      fileName: 'custom-spot.pdf',
      bytes,
      plateRoleOverrides: { 'spot:CustomSpot_X': 'dieline' },
    });
    expect(asDieline.issues.some((i) => i.ruleId === 'dieline-overprint-off')).toBe(true);
    expect(asDieline.summary.printablePlateCount).toBe(0);

    // 手動で white に変更 → 白版ノックアウト不備が即座に発火
    const asWhite = await inspectDocument({
      fileName: 'custom-spot.pdf',
      bytes,
      plateRoleOverrides: { 'spot:CustomSpot_X': 'white' },
    });
    expect(asWhite.issues.some((i) => i.ruleId === 'white-knockout-risk')).toBe(true);
  });

  it('抜き型レイヤー内の非特色 CMYK・DeviceCMYK スミ細線の OPM=0・Form XObject 内の抜き型 OP 漏れをすべて検出する', async () => {
    const bytes = createAdvancedOverprintEdgePdf();
    const result = await inspectDocument({ fileName: 'advanced-op.pdf', bytes });

    const ruleIds = result.issues.map((i) => i.ruleId);
    expect(ruleIds).toContain('dieline-not-spot');
    expect(ruleIds).toContain('black-overprint-off');
    expect(ruleIds).toContain('dieline-overprint-off');

    const opmIssue = result.issues.find((i) => i.ruleId === 'black-overprint-off');
    expect(opmIssue?.measuredValue).toContain('OPM=0');
  });
});

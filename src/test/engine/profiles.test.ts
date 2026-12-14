import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_PROFILES,
  duplicateProfile,
  exportProfilesToJson,
  parseProfilesFromJson,
} from '../../engine/profiles';
import { inspectDocument } from '../../engine/preflightEngine';
import { createStructureIssuesPdf } from '../fixtures/preflightFixtures';

describe('チケット 04: 4 標準プリセットとカスタムプロファイル管理・JSON 共有', () => {
  it('グラビア・フレキソ(軟包装)・フレキソ(段ボール)・オフセットの 4 標準プリセットが読み取り専用で初期搭載されている', () => {
    expect(BUILT_IN_PROFILES).toHaveLength(4);
    expect(BUILT_IN_PROFILES.every((p) => p.isBuiltIn)).toBe(true);

    const names = BUILT_IN_PROFILES.map((p) => p.name);
    expect(names).toEqual([
      'グラビア（軟包装フィルム標準）',
      'フレキソ（軟包装・ラベル標準）',
      'フレキソ（段ボール標準）',
      'オフセット（紙器・パッケージ標準）',
    ]);

    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const corrugated = BUILT_IN_PROFILES.find((p) => p.printMethod === 'flexo-corrugated')!;
    const offset = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;

    // 段ボールは解像度基準が緩く、文字・線幅基準は太い
    expect(corrugated.rules.minImageDpi).toBeLessThan(offset.rules.minImageDpi);
    expect(corrugated.rules.minTextPt).toBeGreaterThan(offset.rules.minTextPt);
    expect(corrugated.rules.minLineWidthMm).toBeGreaterThan(gravure.rules.minLineWidthMm);
  });

  it('同一テスト PDF に対してプロファイルと重要度（NG / 警告 / OFF）を切り替えると判定結果が変化する', async () => {
    const bytes = createStructureIssuesPdf();
    const offset = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;

    // オフセット標準（上限 6 版・塗り足し 3mm）では 9 版超過 & 塗り足し不足 NG
    const offsetResult = await inspectDocument({
      fileName: 'issues.pdf',
      bytes,
      ruleConfig: offset.rules,
    });
    expect(offsetResult.issues.some((i) => i.ruleId === 'plate-count-exceeded')).toBe(true);
    expect(offsetResult.issues.some((i) => i.ruleId === 'bleed-insufficient')).toBe(true);

    // グラビア標準を複製してカスタム化: 上限版数 10 版、RGB 混在を OFF、低解像度画像を warning へ変更
    const custom = duplicateProfile(gravure, '自社グラビア工場A');
    expect(custom.isBuiltIn).toBe(false);
    custom.rules.maxPlateCount = 10;
    custom.rules.severities.rgbColorUsed = 'off';
    custom.rules.severities.imageLowDpi = 'warning';

    const customResult = await inspectDocument({
      fileName: 'issues.pdf',
      bytes,
      ruleConfig: custom.rules,
    });
    expect(customResult.issues.some((i) => i.ruleId === 'plate-count-exceeded')).toBe(false);
    expect(customResult.issues.some((i) => i.ruleId === 'rgb-color-used')).toBe(false);
    const imgIssue = customResult.issues.find((i) => i.ruleId === 'image-low-dpi');
    expect(imgIssue?.severity).toBe('warning');
  });

  it('カスタムプロファイルをバージョン付き JSON へエクスポート・再インポートして完全往復し、同名衝突時は安全にリネームする', () => {
    const base = BUILT_IN_PROFILES[0];
    const custom = duplicateProfile(base, '得意先A向けグラビア');
    custom.rules.minBleedMm = 2.5;
    custom.rules.minTextPt = 6.0;
    custom.rules.keywordRules.white = [...custom.rules.keywordRules.white, '特白'];

    const json = exportProfilesToJson([custom]);
    const parsedRaw = JSON.parse(json);
    expect(parsedRaw.schemaVersion).toBe(1);
    expect(parsedRaw.profiles).toHaveLength(1);

    // 新規環境へのインポート
    const freshImport = parseProfilesFromJson(json, BUILT_IN_PROFILES);
    expect(freshImport.imported).toHaveLength(1);
    expect(freshImport.renamed).toHaveLength(0);
    expect(freshImport.imported[0].name).toBe('得意先A向けグラビア');
    expect(freshImport.imported[0].isBuiltIn).toBe(false);
    expect(freshImport.imported[0].rules.minBleedMm).toBe(2.5);
    expect(freshImport.imported[0].rules.keywordRules.white).toContain('特白');

    // 同名がすでに存在する環境へのインポート → 安全にリネームされる
    const conflictImport = parseProfilesFromJson(json, [...BUILT_IN_PROFILES, custom]);
    expect(conflictImport.imported).toHaveLength(1);
    expect(conflictImport.renamed).toHaveLength(1);
    expect(conflictImport.imported[0].name).not.toBe('得意先A向けグラビア');
    expect(conflictImport.imported[0].name).toContain('得意先A向けグラビア');
  });

  it('不正な JSON やスキーマ違反のインポートは分かりやすい日本語エラーで拒否する', () => {
    expect(() => parseProfilesFromJson('{ broken json', BUILT_IN_PROFILES)).toThrow(/JSON/);
    expect(() =>
      parseProfilesFromJson(JSON.stringify({ schemaVersion: 99, profiles: [] }), BUILT_IN_PROFILES),
    ).toThrow(/バージョン/);
    expect(() =>
      parseProfilesFromJson(
        JSON.stringify({
          schemaVersion: 1,
          profiles: [{ name: '壊れたプロファイル', printMethod: 'gravure', rules: { minImageDpi: -10 } }],
        }),
        BUILT_IN_PROFILES,
      ),
    ).toThrow();
  });
});

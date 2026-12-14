import { describe, expect, it } from 'vitest';
import { inspectDocument } from '../../engine/preflightEngine';
import {
  createCleanCmykPdf,
  createStructureIssuesPdf,
} from '../fixtures/preflightFixtures';
import { createSyntheticPdf } from '../fixtures/syntheticPdf';

describe('チケット 02: 基本構造プリフライト検査（検版エンジンシーム）', () => {
  it('塗り足し不足・未アウトライン極小文字・低解像度画像・RGB/Lab 混在・版数超過をすべて座標付きで検出する', async () => {
    const bytes = createStructureIssuesPdf();
    const result = await inspectDocument({ fileName: 'issues-sample.pdf', bytes });

    const ruleIds = result.issues.map((issue) => issue.ruleId);

    // 1. 塗り足し不足（1mm < 3mm）
    expect(ruleIds).toContain('bleed-insufficient');
    const bleedIssue = result.issues.find((i) => i.ruleId === 'bleed-insufficient');
    expect(bleedIssue?.measuredValue).toContain('1.0 mm');

    // 2. 未アウトライン文字 + 最小文字サイズ（4pt）+ 白抜き最小文字サイズ（5pt）
    expect(ruleIds).toContain('font-not-outlined');
    expect(ruleIds).toContain('text-too-small');
    expect(ruleIds).toContain('reverse-text-too-small');
    const smallTextIssue = result.issues.find((i) => i.ruleId === 'text-too-small');
    expect(smallTextIssue?.bboxPt).toBeDefined();
    expect(smallTextIssue?.detail).toContain('Helvetica');

    // 3. 低解像度画像（約 10 dpi < 300 dpi）
    expect(ruleIds).toContain('image-low-dpi');
    const imgIssue = result.issues.find((i) => i.ruleId === 'image-low-dpi');
    expect(imgIssue?.bboxPt).toBeDefined();
    expect(imgIssue?.measuredValue).toMatch(/\d+ dpi/);

    // 4. RGB / Lab 混在
    expect(ruleIds).toContain('rgb-color-used');
    expect(ruleIds).toContain('lab-color-used');
    const rgbIssue = result.issues.find((i) => i.ruleId === 'rgb-color-used');
    expect(rgbIssue?.bboxPt).toBeDefined();

    // 5. 使用版（CMYK 4 版 + 特色 5 版 = 9 版 > 上限 8 版）
    expect(result.plates.length).toBe(9);
    expect(ruleIds).toContain('plate-count-exceeded');
    expect(result.summary.errorCount + result.summary.warningCount).toBeGreaterThan(0);
    const passedCategories = result.summary.passedChecks.map((c) => c.category);
    expect(passedCategories).not.toContain('geometry');
    expect(passedCategories).not.toContain('font');
    expect(passedCategories).not.toContain('image');
    expect(passedCategories).not.toContain('color');
    expect(passedCategories).not.toContain('plate');
  });

  it('BleedBox が未設定の PDF は bleed-missing 警告を出し、問題のない他カテゴリは OK として集計される', async () => {
    const bytes = await createSyntheticPdf([{ mediaWidthMm: 100, mediaHeightMm: 100 }]);
    const result = await inspectDocument({ fileName: 'no-bleed.pdf', bytes });

    expect(result.issues.some((i) => i.ruleId === 'bleed-missing')).toBe(true);
    expect(result.summary.okCount).toBeGreaterThan(0);
    expect(result.summary.passedChecks.some((c) => c.category === 'font')).toBe(true);
  });

  it('正常なクリーン CMYK PDF（塗り足し 3mm・高解像度画像・アウトライン済み・4 版以下）は NG/警告ゼロかつ全 5 カテゴリ OK になる', async () => {
    const bytes = createCleanCmykPdf();
    const result = await inspectDocument({ fileName: 'clean-cmyk.pdf', bytes });

    expect(result.issues.filter((i) => i.severity === 'error')).toHaveLength(0);
    expect(result.issues.filter((i) => i.severity === 'warning')).toHaveLength(0);
    expect(result.summary.errorCount).toBe(0);
    expect(result.summary.warningCount).toBe(0);
    expect(result.summary.okCount).toBeGreaterThanOrEqual(5);
    expect(result.summary.status).toBe('ok');
    expect(result.plates.length).toBeGreaterThanOrEqual(2);
    expect(result.plates.length).toBeLessThanOrEqual(4);
  });
});

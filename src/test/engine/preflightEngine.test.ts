import { describe, expect, it } from 'vitest';
import {
  inspectDocument,
  renderDocumentPage,
  MAX_FILE_SIZE_BYTES,
  PreflightError,
} from '../../engine/preflightEngine';
import {
  createCorruptedPdfBytes,
  createEncryptedPdf,
  createIllustratorPlaceholderAiBytes,
  createLegacyGrsBytes,
  createNonPdfCompatibleAiBytes,
  createSyntheticPdf,
} from '../fixtures/syntheticPdf';

describe('検版エンジンシーム: 入力検証と基本構造・レンダリング', () => {
  describe('入力バリデーション（非対応形式・上限超過・破損・暗号化）', () => {
    it('レガシー PackEdge .grs ファイルを拒否し日本語のエラーと対処法を返す', async () => {
      const bytes = createLegacyGrsBytes();

      await expect(
        inspectDocument({ fileName: 'package.grs', bytes }),
      ).rejects.toMatchObject({
        name: 'PreflightError',
        code: 'UNSUPPORTED_GRS',
      });

      try {
        await inspectDocument({ fileName: 'package.grs', bytes });
      } catch (err) {
        expect(err).toBeInstanceOf(PreflightError);
        const pfErr = err as PreflightError;
        expect(pfErr.message).toContain('GRS');
        expect(pfErr.recommendation).toContain('Normalized PDF');
      }
    });

    it('PDF 互換データを含まない .ai ファイル（PostScript 形式）を拒否し再保存の対処法を返す', async () => {
      const bytes = createNonPdfCompatibleAiBytes();

      try {
        await inspectDocument({ fileName: 'design.ai', bytes });
        expect.unreachable('例外が投げられるべき');
      } catch (err) {
        expect(err).toBeInstanceOf(PreflightError);
        const pfErr = err as PreflightError;
        expect(pfErr.code).toBe('AI_WITHOUT_PDF_COMPATIBILITY');
        expect(pfErr.recommendation).toContain('PDF 互換ファイルを作成');
      }
    });

    it('現行 Illustrator の PDF 互換オフ保存（プレースホルダー PDF 付き .ai）を拒否する', async () => {
      const bytes = await createIllustratorPlaceholderAiBytes();

      await expect(
        inspectDocument({ fileName: 'placeholder.ai', bytes }),
      ).rejects.toMatchObject({
        code: 'AI_WITHOUT_PDF_COMPATIBILITY',
      });
    });

    it('300MB を超えるファイルを拒否する', async () => {
      const tinyBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);

      await expect(
        inspectDocument({
          fileName: 'huge.pdf',
          bytes: tinyBytes,
          declaredSizeBytes: MAX_FILE_SIZE_BYTES + 1,
        }),
      ).rejects.toMatchObject({
        code: 'FILE_TOO_LARGE',
      });
    });

    it('暗号化（パスワード保護）された PDF を拒否する', async () => {
      const bytes = await createEncryptedPdf();

      await expect(
        inspectDocument({ fileName: 'locked.pdf', bytes }),
      ).rejects.toMatchObject({
        code: 'ENCRYPTED_PDF',
      });
    });

    it('破損した PDF バイト列を拒否する', async () => {
      const bytes = createCorruptedPdfBytes();

      await expect(
        inspectDocument({ fileName: 'broken.pdf', bytes }),
      ).rejects.toMatchObject({
        code: 'CORRUPTED_PDF',
      });
    });
  });

  describe('正常 PDF および PDF 互換 .ai の読み込みと寸法抽出', () => {
    it('TrimBox と BleedBox を持つ PDF から仕上がりサイズ（mm）と塗り足し幅（mm）を厳密に抽出する', async () => {
      // MediaBox: 120 x 170mm, BleedBox: 106 x 156mm (上下左右 3mm), TrimBox: 100 x 150mm
      const bytes = await createSyntheticPdf([
        {
          mediaWidthMm: 120,
          mediaHeightMm: 170,
          bleedBoxMm: { x: 7, y: 7, width: 106, height: 156 },
          trimBoxMm: { x: 10, y: 10, width: 100, height: 150 },
        },
        {
          mediaWidthMm: 210,
          mediaHeightMm: 297,
        },
      ]);

      const result = await inspectDocument({ fileName: 'pouch.pdf', bytes });

      expect(result.fileName).toBe('pouch.pdf');
      expect(result.sourceFormat).toBe('pdf');
      expect(result.pageCount).toBe(2);

      const page1 = result.pages[0];
      expect(page1.pageNumber).toBe(1);
      expect(page1.hasTrimBox).toBe(true);
      expect(page1.hasBleedBox).toBe(true);
      expect(page1.trimSizeMm.width).toBeCloseTo(100, 1);
      expect(page1.trimSizeMm.height).toBeCloseTo(150, 1);
      expect(page1.bleedMarginsMm.top).toBeCloseTo(3, 1);
      expect(page1.bleedMarginsMm.right).toBeCloseTo(3, 1);
      expect(page1.bleedMarginsMm.bottom).toBeCloseTo(3, 1);
      expect(page1.bleedMarginsMm.left).toBeCloseTo(3, 1);

      // 2 ページ目は TrimBox / BleedBox 未設定 → MediaBox にフォールバックし塗り足し 0mm
      const page2 = result.pages[1];
      expect(page2.hasTrimBox).toBe(false);
      expect(page2.hasBleedBox).toBe(false);
      expect(page2.trimSizeMm.width).toBeCloseTo(210, 1);
      expect(page2.trimSizeMm.height).toBeCloseTo(297, 1);
      expect(page2.bleedMarginsMm.left).toBeCloseTo(0, 1);
    });

    it('PDF 互換データを含む .ai ファイルを ai-pdf-compatible として正常に読み込める', async () => {
      const bytes = await createSyntheticPdf([
        {
          mediaWidthMm: 100,
          mediaHeightMm: 80,
          trimBoxMm: { x: 5, y: 5, width: 90, height: 70 },
          bleedBoxMm: { x: 2, y: 2, width: 96, height: 76 },
        },
      ]);

      const result = await inspectDocument({ fileName: 'label-front.ai', bytes });

      expect(result.sourceFormat).toBe('ai-pdf-compatible');
      expect(result.pageCount).toBe(1);
      expect(result.pages[0].trimSizeMm.width).toBeCloseTo(90, 1);
      expect(result.pages[0].trimSizeMm.height).toBeCloseTo(70, 1);
    });

    it('TrimBox 未設定で CropBox が設定された PDF は CropBox へフォールバックする', async () => {
      const bytes = await createSyntheticPdf([
        {
          mediaWidthMm: 120,
          mediaHeightMm: 120,
          cropBoxMm: { x: 10, y: 10, width: 100, height: 90 },
        },
      ]);

      const result = await inspectDocument({ fileName: 'crop-only.pdf', bytes });

      expect(result.pages[0].hasTrimBox).toBe(false);
      expect(result.pages[0].trimSizeMm.width).toBeCloseTo(100, 1);
      expect(result.pages[0].trimSizeMm.height).toBeCloseTo(90, 1);
    });
  });

  describe('ページレンダリング（MuPDF WASM）', () => {
    it('指定したページを白紙ベース不透明 RGBA 画像としてレンダリングし、有効なピクセルデータと解像度を返す', async () => {
      const bytes = await createSyntheticPdf([{ mediaWidthMm: 100, mediaHeightMm: 100 }]);

      const rendered = await renderDocumentPage(bytes, 0, { targetDpi: 72 });

      // 100mm at 72dpi ≈ 283.46px
      expect(rendered.width).toBeGreaterThanOrEqual(280);
      expect(rendered.width).toBeLessThanOrEqual(288);
      expect(rendered.height).toBeGreaterThanOrEqual(280);
      expect(rendered.height).toBeLessThanOrEqual(288);
      expect(rendered.effectiveDpi).toBeCloseTo(72, 1);
      expect(rendered.rgba.length).toBe(rendered.width * rendered.height * 4);
      // 用紙余白（左上 2,2）が透過せず不透明白 (255,255,255,255) で描画されること
      const marginIdx = (2 * rendered.width + 2) * 4;
      expect(rendered.rgba[marginIdx]).toBe(255);
      expect(rendered.rgba[marginIdx + 1]).toBe(255);
      expect(rendered.rgba[marginIdx + 2]).toBe(255);
      expect(rendered.rgba[marginIdx + 3]).toBe(255);
      // 描画したシアン系矩形の非白ピクセルが存在することを確認
      const centerIdx = (Math.floor(rendered.height / 2) * rendered.width + Math.floor(rendered.width / 2)) * 4;
      expect(rendered.rgba[centerIdx]).toBeLessThan(100); // R が低い（青・シアン系）
      expect(rendered.rgba[centerIdx + 2]).toBeGreaterThan(150); // B が高い
      expect(rendered.rgba[centerIdx + 3]).toBe(255); // Alpha 不透明
    });

    it('超大型ページではメモリ保護のため最大ピクセル数上限内に DPI を自動調整する', async () => {
      // 2000mm x 2000mm の超大型段ボール展開図相当
      const bytes = await createSyntheticPdf([{ mediaWidthMm: 2000, mediaHeightMm: 2000 }]);

      const rendered = await renderDocumentPage(bytes, 0, {
        targetDpi: 150,
        maxTotalPixels: 1_000_000,
      });

      expect(rendered.width * rendered.height).toBeLessThanOrEqual(1_050_000);
      expect(rendered.effectiveDpi).toBeLessThan(150);
    });
  });
});

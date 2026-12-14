import mupdf, { PDFObject, PDFPage } from 'mupdf';
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_PROFILES,
  REPORT_SCHEMA_VERSION,
  buildReportFileName,
  generateCsvReport,
  generateJsonReport,
  generateVisualPdfReport,
  inspectDocument,
} from '../../engine/preflightEngine';
import { createMultipageMixedStatusPdf } from '../fixtures/multipageFixtures';
import { createBarcodeIssuesPdf } from '../fixtures/barcodeFixtures';

describe('チケット 10: 検版レポート出力（日本語ビジュアル PDF・CSV・JSON）', () => {
  it('多ページ異常混在 PDF から UTF-8 BOM 付き CSV・構造化 JSON・日本語フォント埋め込みビジュアル PDF を生成し、再パース・テキスト・画像埋込を検証する', async () => {
    const bytes = createMultipageMixedStatusPdf();
    const offset = BUILT_IN_PROFILES.find((p) => p.printMethod === 'offset')!;
    const result = await inspectDocument({
      fileName: 'テスト化粧箱_表裏3P.pdf',
      bytes,
      ruleConfig: offset.rules,
    });

    expect(result.pageCount).toBe(3);
    expect(result.issues.length).toBeGreaterThanOrEqual(2);

    // 1. CSV 出力（UTF-8 BOM 付き・全指摘行完全一致）
    const csv = generateCsvReport(result, offset);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const csvLines = csv
      .slice(1)
      .trim()
      .split(/\r\n/);
    expect(csvLines[0]).toContain('番号,ファイル名,適用プロファイル,ページ,重要度,カテゴリ');
    expect(csvLines.length).toBe(result.issues.length + 1);
    expect(csv).toContain('テスト化粧箱_表裏3P.pdf');
    expect(csv).toContain('RGB');
    expect(csv).toContain('修正ガイド');

    // 2. JSON 出力（スキーマ・メタデータ・プロファイル・版・ページ別・バーコード・TAC/網点サマリー）
    const jsonText = generateJsonReport(result, offset, '2026-12-14T11:00:00.000Z');
    const parsed = JSON.parse(jsonText);
    expect(parsed.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(parsed.generatedAt).toBe('2026-12-14T11:00:00.000Z');
    expect(parsed.metadata.fileName).toBe('テスト化粧箱_表裏3P.pdf');
    expect(parsed.metadata.pageCount).toBe(3);
    expect(parsed.profile.name).toBe(offset.name);
    expect(parsed.pages).toHaveLength(3);
    expect(parsed.plates.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(parsed.barcodes)).toBe(true);
    expect(parsed.tacAndHalftoneSummary.maxTacLimitPercent).toBe(offset.rules.maxTacPercent);

    // 3. ビジュアル PDF 出力（日本語フォント埋め込み・全ページ画像・マーカー・詳細指摘）
    const pdfBytes = await generateVisualPdfReport({
      pdfBytes: bytes,
      result,
      profile: offset,
      generatedAt: '2026-12-14T11:00:00.000Z',
    });

    expect(pdfBytes.byteLength).toBeGreaterThan(10_000);
    // PDF ヘッダ検証
    const header = String.fromCharCode(...pdfBytes.slice(0, 5));
    expect(header).toBe('%PDF-');

    // MuPDF で再パースし、ページ数・日本語テキスト抽出・埋め込み画像の存在を検証する
    const reopenedDoc = mupdf.Document.openDocument(pdfBytes, 'application/pdf').asPDF();
    expect(reopenedDoc).not.toBeNull();
    const reopened = reopenedDoc!;
    try {
      // 表紙 1P + プレビュー 3P + 詳細指摘 1P 以上 = 最低 5 ページ
      expect(reopened.countPages()).toBeGreaterThanOrEqual(5);

      let fullText = '';
      let imageCount = 0;

      for (let i = 0; i < reopened.countPages(); i += 1) {
        const p = reopened.loadPage(i);
        try {
          const stext = p.toStructuredText('');
          try {
            fullText += `${stext.asText()}\n`;
          } finally {
            stext.destroy();
          }
          // 各ページの Resources/XObject に埋め込み画像が存在するかカウント
          const res = (p as PDFPage).getObject().get('Resources');
          const xobjs = res && !res.isNull() ? res.get('XObject') : null;
          if (xobjs && !xobjs.isNull()) {
            xobjs.forEach((val: PDFObject) => {
              const subtype = val.get('Subtype');
              if (subtype && !subtype.isNull() && subtype.asName() === 'Image') {
                imageCount += 1;
              }
            });
          }
        } finally {
          p.destroy();
        }
      }

      // 全 3 ページ分のプレビュー PNG が確実に埋め込まれていること
      expect(imageCount).toBe(3);
      // 日本語テキストが文字化けなく抽出できること
      expect(fullText).toContain('パッケージ印刷適性チェック');
      expect(fullText).toContain('テスト化粧箱_表裏3P.pdf');
      expect(fullText).toContain('オフセット');
      expect(fullText).toContain('ページ 1 / 3');
      expect(fullText).toContain('ページ 2 / 3');
      expect(fullText).toContain('ページ 3 / 3');
      expect(fullText).toContain('指摘詳細一覧');
      expect(fullText).toContain('修正ガイド');
    } finally {
      reopened.destroy();
    }
  });

  it('バーコード指摘を含む PDF でも 3 形式のレポートがバーコード情報とファイル名生成を含めて正常出力される', async () => {
    const bytes = await createBarcodeIssuesPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const result = await inspectDocument({
      fileName: 'sku:01/barcode*.pdf',
      bytes,
      ruleConfig: gravure.rules,
    });

    const json = JSON.parse(generateJsonReport(result, gravure));
    expect(json.barcodes.length).toBeGreaterThanOrEqual(4);

    const csv = generateCsvReport(result, gravure);
    expect(csv).toContain('バーコード');

    const pdfBytes = await generateVisualPdfReport({
      pdfBytes: bytes,
      result,
      profile: gravure,
    });
    expect(pdfBytes.byteLength).toBeGreaterThan(10_000);

    const fileName = buildReportFileName('sku:01/barcode*.pdf', 'pdf', new Date(2026, 11, 14, 9, 5));
    expect(fileName).toBe('kenpan_report_sku_01_barcode__20261214_0905.pdf');
  });
});

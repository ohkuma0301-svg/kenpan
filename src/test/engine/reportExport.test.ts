import mupdf, { PDFObject, PDFPage } from 'mupdf';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_PROFILES,
  IssueCategory,
  REPORT_SCHEMA_VERSION,
  buildReportFileName,
  generateCsvReport,
  generateJsonReport,
  generateVisualPdfReport,
  inspectDocument,
} from '../../engine/preflightEngine';
import { escapeCsvCell } from '../../engine/reportGenerator';
import { createBarcodeIssuesPdf } from '../fixtures/barcodeFixtures';
import { createCleanThickLinesPdf, createHairlineAndOutlinedTextPdf } from '../fixtures/hairlineFixtures';
import { createOverprintIssuesPdf } from '../fixtures/overprintFixtures';
import { createStructureIssuesPdf } from '../fixtures/preflightFixtures';
import { createTacAndHalftoneIssuesPdf } from '../fixtures/tacHalftoneFixtures';

/**
 * 既存フィクスチャ 5 種を pdf-lib で結合し、全 10 検査カテゴリすべての指摘を含む 5 ページ合成 PDF を構築する。
 */
async function createAllTenCategoriesMultipagePdf(): Promise<Uint8Array> {
  const sources: Uint8Array[] = [
    createStructureIssuesPdf(),
    createOverprintIssuesPdf(),
    createHairlineAndOutlinedTextPdf(),
    createTacAndHalftoneIssuesPdf(),
    await createBarcodeIssuesPdf(),
  ];

  const merged = await PDFDocument.create();
  for (const srcBytes of sources) {
    const srcDoc = await PDFDocument.load(srcBytes);
    const copied = await merged.copyPages(srcDoc, srcDoc.getPageIndices());
    for (const p of copied) {
      merged.addPage(p);
    }
  }
  return merged.save();
}

/** RFC 4180 準拠の簡易 CSV パーサー（テスト検証用） */
function parseCsvRows(csvWithoutBom: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvWithoutBom.length; i += 1) {
    const ch = csvWithoutBom[i];
    if (inQuotes) {
      if (ch === '"' && csvWithoutBom[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && csvWithoutBom[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

describe('チケット 10: 検版レポート出力（日本語ビジュアル PDF・CSV・JSON）', () => {
  it('全 10 検査カテゴリの指摘を含む 5 ページ合成 PDF から 3 形式のレポートを生成し、全項目完全性・PDF 再パース・日本語抽出・全ページ画像埋込を検証する', async () => {
    const bytes = await createAllTenCategoriesMultipagePdf();
    const flexoFilm = BUILT_IN_PROFILES.find((p) => p.printMethod === 'flexo-film')!;
    // 版数超過も確実に発火させるため maxPlateCount=4 に調整したプロファイルで検査
    const profile = {
      ...flexoFilm,
      rules: {
        ...flexoFilm.rules,
        maxPlateCount: 4,
      },
    };

    const result = await inspectDocument({
      fileName: 'テスト化粧箱_全10カテゴリ5P.pdf',
      bytes,
      ruleConfig: profile.rules,
    });

    expect(result.pageCount).toBe(5);
    expect(result.inspectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // 全 10 検査カテゴリすべての指摘が結果に含まれていることを前提として保証
    const expectedCategories: IssueCategory[] = [
      'geometry',
      'font',
      'image',
      'color',
      'plate',
      'overprint',
      'hairline',
      'tac',
      'halftone',
      'barcode',
    ];
    const detectedCategories = new Set(result.issues.map((i) => i.category));
    for (const cat of expectedCategories) {
      expect(detectedCategories.has(cat)).toBe(true);
    }

    // 1. CSV 出力（UTF-8 BOM + CRLF・全 13 列完全一致・全指摘行数・RFC 4180 パース検証）
    const csv = generateCsvReport(result, profile);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const parsedRows = parseCsvRows(csv.slice(1));
    expect(parsedRows[0]).toEqual([
      '番号',
      'ファイル名',
      '適用プロファイル',
      'ページ',
      '重要度',
      'カテゴリ',
      'ルールID',
      '項目名',
      '実測値',
      '基準値',
      '座標(mm)',
      '原因・詳細',
      '修正ガイド',
    ]);
    expect(parsedRows.length).toBe(result.issues.length + 1);
    for (let r = 1; r < parsedRows.length; r += 1) {
      expect(parsedRows[r]).toHaveLength(13);
      expect(parsedRows[r][0]).toBe(String(r));
      expect(parsedRows[r][1]).toBe('テスト化粧箱_全10カテゴリ5P.pdf');
      expect(parsedRows[r][12].length).toBeGreaterThan(0); // 修正ガイド必須
    }

    // 2. JSON 出力（全 7 セクション・inspectedAt・layerNames・バーコード・TAC/網点 3 種カウント）
    const jsonText = generateJsonReport(result, profile, '2026-12-14T11:00:00.000Z');
    const parsed = JSON.parse(jsonText);
    expect(parsed.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(parsed.generatedAt).toBe('2026-12-14T11:00:00.000Z');
    expect(parsed.metadata.fileName).toBe('テスト化粧箱_全10カテゴリ5P.pdf');
    expect(parsed.metadata.inspectedAt).toBe(result.inspectedAt);
    expect(parsed.metadata.pageCount).toBe(5);
    expect(parsed.profile.name).toBe(profile.name);
    expect(parsed.pages).toHaveLength(5);
    expect(parsed.issues).toHaveLength(result.issues.length);
    expect(parsed.plates.some((p: { role: string }) => p.role === 'dieline')).toBe(true);
    expect(parsed.plates.some((p: { role: string }) => p.role === 'white')).toBe(true);
    expect(Array.isArray(parsed.plates[0].layerNames)).toBe(true);
    expect(parsed.barcodes.length).toBeGreaterThanOrEqual(4);
    expect(parsed.barcodes[0].bboxMm).toContain('mm');
    expect(parsed.tacAndHalftoneSummary.tacIssueCount).toBeGreaterThanOrEqual(1);
    expect(parsed.tacAndHalftoneSummary.highlightIssueCount).toBeGreaterThanOrEqual(1);
    expect(parsed.tacAndHalftoneSummary.gradientHardEdgeIssueCount).toBeGreaterThanOrEqual(1);
    expect(parsed.tacAndHalftoneSummary.shadowIssueCount).toBeGreaterThanOrEqual(1);
    expect(parsed.tacAndHalftoneSummary.issues[0].number).toBeGreaterThanOrEqual(1);

    // 3. ビジュアル PDF 出力（再パース・ページ数・5 ページ全画像埋込・フォント埋込・全日本語情報抽出）
    const pdfBytes = await generateVisualPdfReport({
      pdfBytes: bytes,
      result,
      profile,
      generatedAt: '2026-12-14T11:00:00.000Z',
    });

    expect(String.fromCharCode(...pdfBytes.slice(0, 5))).toBe('%PDF-');

    const reopenedDoc = mupdf.Document.openDocument(pdfBytes, 'application/pdf').asPDF();
    expect(reopenedDoc).not.toBeNull();
    const reopened = reopenedDoc!;
    try {
      // 表紙 1P 以上 + 全 5 ページプレビュー + 詳細指摘ページ 1P 以上 = 最低 7 ページ
      expect(reopened.countPages()).toBeGreaterThanOrEqual(7);

      let fullText = '';
      let imageCount = 0;
      let fontCount = 0;

      for (let i = 0; i < reopened.countPages(); i += 1) {
        const p = reopened.loadPage(i);
        try {
          const stext = p.toStructuredText('');
          try {
            fullText += `${stext.asText()}\n`;
          } finally {
            stext.destroy();
          }
          const res = (p as PDFPage).getObject().get('Resources');
          if (res && !res.isNull()) {
            const xobjs = res.get('XObject');
            if (xobjs && !xobjs.isNull()) {
              xobjs.forEach((val: PDFObject) => {
                const subtype = val.get('Subtype');
                if (subtype && !subtype.isNull() && subtype.asName() === 'Image') {
                  imageCount += 1;
                }
              });
            }
            const fonts = res.get('Font');
            if (fonts && !fonts.isNull()) {
              fonts.forEach(() => {
                fontCount += 1;
              });
            }
          }
        } finally {
          p.destroy();
        }
      }

      // 全 5 ページ分のプレビュー PNG と埋め込み日本語フォントが存在すること
      expect(imageCount).toBe(5);
      expect(fontCount).toBeGreaterThanOrEqual(1);

      // 表紙・全ページサマリー・使用版・各ページプレビュー・詳細指摘の日本語抽出確認
      expect(fullText).toContain('パッケージ印刷適性チェック');
      expect(fullText).toContain('テスト化粧箱_全10カテゴリ5P.pdf');
      expect(fullText).toContain('検査日時');
      expect(fullText).toContain('NG（要修正）');
      expect(fullText).toContain('全ページサマリー');
      expect(fullText).toContain('抜き型（印刷対象外）');
      expect(fullText).toContain('白版');
      for (let p = 1; p <= 5; p += 1) {
        expect(fullText).toContain(`ページ ${p} / 5`);
      }
      expect(fullText).toContain('指摘詳細一覧');
      expect(fullText).toContain('総インキ量');
      expect(fullText).toContain('バーコード');
      expect(fullText).toContain('修正ガイド');
    } finally {
      reopened.destroy();
    }
  });

  it('CSV エスケープ（カンマ・改行・引用符・数式インジェクション・負の数値）とファイル名サニタイズが仕様通り動作する', () => {
    expect(escapeCsvCell('通常テキスト')).toBe('通常テキスト');
    expect(escapeCsvCell('-1.5')).toBe('-1.5');
    expect(escapeCsvCell('a,b"c')).toBe('"a,b""c"');
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('  +SUM(A1:A2)')).toBe("'  +SUM(A1:A2)");

    const fileName = buildReportFileName(
      'sku:01/barcode*...pdf',
      'pdf',
      new Date(2026, 11, 14, 9, 5, 7),
    );
    expect(fileName).toBe('kenpan_report_sku_01_barcode__20261214_090507.pdf');
  });

  it('境界ケース（0 件合格 PDF、1 ページ超の極長指摘カード、絵文字・長大ファイル名・MediaBox 外座標）でもクラッシュせず妥当 PDF を生成する', async () => {
    const cleanBytes = createCleanThickLinesPdf();
    const gravure = BUILT_IN_PROFILES.find((p) => p.printMethod === 'gravure')!;
    const cleanResult = await inspectDocument({
      fileName: 'clean-ok.pdf',
      bytes: cleanBytes,
      ruleConfig: gravure.rules,
    });

    // 1. 0 件合格 PDF の CSV（ヘッダーのみ）およびビジュアル PDF
    const cleanCsv = generateCsvReport(cleanResult, gravure);
    expect(parseCsvRows(cleanCsv.slice(1))).toHaveLength(1);
    const cleanPdf = await generateVisualPdfReport({
      pdfBytes: cleanBytes,
      result: cleanResult,
      profile: gravure,
    });
    expect(String.fromCharCode(...cleanPdf.slice(0, 5))).toBe('%PDF-');

    // 2. 極長指摘カード（1 ページ超）＋絵文字＋長大ファイル名＋MediaBox 外座標での耐性検証
    const longText = 'これは極端に長い指摘テキストです。'.repeat(180);
    const stressResult = {
      ...cleanResult,
      fileName: `${'超長いパッケージ入稿データ名_'.repeat(6)}🎉.pdf`,
      issues: [
        {
          id: 'stress-1',
          ruleId: 'hairline-stroke' as const,
          pageNumber: 1,
          severity: 'info' as const,
          category: 'hairline' as const,
          title: '極長指摘テスト 🎉 絵文字混在',
          detail: longText,
          measuredValue: '-0.05 mm',
          thresholdValue: '0.15 mm 以上',
          recommendation: `修正手順: ${longText}`,
          bboxPt: { x0: -50, y0: -20, x1: 9999, y1: 9999 },
        },
      ],
    };

    const stressPdf = await generateVisualPdfReport({
      pdfBytes: cleanBytes,
      result: stressResult,
      profile: gravure,
    });
    const reopened = mupdf.Document.openDocument(stressPdf, 'application/pdf').asPDF()!;
    try {
      // 極長カードが行分割されて複数詳細ページに収まること（表紙 1P + プレビュー 1P + 詳細 2P 以上）
      expect(reopened.countPages()).toBeGreaterThanOrEqual(4);
    } finally {
      reopened.destroy();
    }
  });
});

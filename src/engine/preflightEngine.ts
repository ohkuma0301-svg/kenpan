import mupdf, { Document as MuPdfDocument, PDFDocument, PDFPage, Rect } from 'mupdf';
import { analyzePageBarcodes } from './barcodeAnalyzer';
import { EskoInkEntry, extractEskoInksFromDocument } from './eskoXmp';
import { analyzePageHairlinesAndThinPaths } from './hairlineAnalyzer';
import { analyzePageOverprintAndSpecialPlates } from './overprintAnalyzer';
import { RawPlateRecord, classifyPlate, mergePlateRecord } from './plateClassifier';
import {
  buildInspectionSummary,
  buildPlateCountIssues,
  sortPlates,
} from './plateEvaluation';
import { mergeRuleConfig } from './profiles';
import {
  renderArtworkScanSurfaceFromPage,
  renderPageSeparationsFromDoc,
} from './separationRenderer';
import { analyzePageStructure } from './structureAnalyzer';
import { analyzePageTacAndHalftone } from './tacHalftoneAnalyzer';
import {
  BoxRectPt,
  DEFAULT_MAX_TOTAL_PIXELS,
  DEFAULT_RENDER_DPI,
  DetectedBarcode,
  DocumentInspectionResult,
  InspectionInput,
  InspectionProgress,
  PageGeometry,
  PageSeparationData,
  PageThumbnail,
  PreflightError,
  PreflightIssue,
  RenderPageOptions,
  RenderedPageImage,
  SizeMm,
} from './types';
import { validateInspectionInput } from './validation';

export * from './types';
export * from './profiles';
export { validateFileSize, validateInspectionInput } from './validation';
export { parseEskoInksFromXmp } from './eskoXmp';
export { buildInspectionSummary, reapplyPlateRoles } from './plateEvaluation';
export { compositeSeparations, sampleSeparationsAt } from './separationComposite';
export { renderPageSeparations } from './separationRenderer';
export {
  analyzePageTacAndHalftone,
  buildHalftoneOverlayRgba,
  buildTacHeatmapRgba,
} from './tacHalftoneAnalyzer';
export {
  analyzePageBarcodes,
  verifyBarcodeCheckDigit,
  verifyMod10Weight3CheckDigit,
} from './barcodeAnalyzer';
export {
  REPORT_SCHEMA_VERSION,
  buildReportFileName,
  generateCsvReport,
  generateJsonReport,
} from './reportGenerator';
export { generateVisualPdfReport, renderPageReportSnapshots } from './pdfReportGenerator';

const MM_PER_PT = 25.4 / 72;
const AI_NO_PDF_COMPAT_MARKERS = [
  'saved without pdf content',
  'pdf 互換ファイルを作成',
  'pdf互換ファイルを作成',
];

function ptToMm(pt: number): number {
  return pt * MM_PER_PT;
}

function normalizeBoxRelativeToMedia(box: Rect, media: Rect): BoxRectPt {
  const [mx0, my0] = media;
  return {
    x0: box[0] - mx0,
    y0: box[1] - my0,
    x1: box[2] - mx0,
    y1: box[3] - my0,
  };
}

function boxSizeMm(box: BoxRectPt): SizeMm {
  return {
    width: Math.max(0, ptToMm(box.x1 - box.x0)),
    height: Math.max(0, ptToMm(box.y1 - box.y0)),
  };
}

function hasExplicitPageBox(
  page: PDFPage,
  boxName: 'CropBox' | 'TrimBox' | 'BleedBox',
): boolean {
  const pageObj = page.getObject();
  const boxObj = pageObj.get(boxName);
  return !boxObj.isNull();
}

function isIllustratorNoPdfPlaceholder(page: PDFPage): boolean {
  const stext = page.toStructuredText('');
  try {
    const normalized = stext.asText().replace(/\s+/g, ' ').toLowerCase();
    return AI_NO_PDF_COMPAT_MARKERS.some((marker) => normalized.includes(marker));
  } finally {
    stext.destroy();
  }
}

function extractPageGeometry(page: PDFPage, pageIndex: number): PageGeometry {
  const hasTrimBox = hasExplicitPageBox(page, 'TrimBox');
  const hasBleedBox = hasExplicitPageBox(page, 'BleedBox');
  const hasCropBox = hasExplicitPageBox(page, 'CropBox');

  const mediaRect = page.getBounds('MediaBox');
  const trimFallbackRect = hasCropBox ? page.getBounds('CropBox') : mediaRect;
  const trimRect = hasTrimBox ? page.getBounds('TrimBox') : trimFallbackRect;
  const bleedRect = hasBleedBox ? page.getBounds('BleedBox') : trimRect;

  const mediaBoxPt = normalizeBoxRelativeToMedia(mediaRect, mediaRect);
  const trimBoxPt = normalizeBoxRelativeToMedia(trimRect, mediaRect);
  const bleedBoxPt = normalizeBoxRelativeToMedia(bleedRect, mediaRect);

  const bleedMarginsMm = hasBleedBox
    ? {
        top: Math.max(0, ptToMm(trimBoxPt.y0 - bleedBoxPt.y0)),
        right: Math.max(0, ptToMm(bleedBoxPt.x1 - trimBoxPt.x1)),
        bottom: Math.max(0, ptToMm(bleedBoxPt.y1 - trimBoxPt.y1)),
        left: Math.max(0, ptToMm(trimBoxPt.x0 - bleedBoxPt.x0)),
      }
    : { top: 0, right: 0, bottom: 0, left: 0 };

  return {
    pageNumber: pageIndex + 1,
    hasTrimBox,
    hasBleedBox,
    mediaBoxPt,
    trimBoxPt,
    bleedBoxPt,
    mediaSizeMm: boxSizeMm(mediaBoxPt),
    trimSizeMm: boxSizeMm(trimBoxPt),
    bleedSizeMm: boxSizeMm(bleedBoxPt),
    bleedMarginsMm,
  };
}

export function openValidatedPdfDocument(bytes: Uint8Array): PDFDocument {
  let doc: MuPdfDocument;
  try {
    doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  } catch {
    throw new PreflightError(
      'CORRUPTED_PDF',
      'PDF データの解析に失敗しました。ファイルが破損している可能性があります。',
      '元の制作ソフト（PackEdge / Illustrator 等）から PDF を再書き出しして再度お試しください。',
    );
  }

  try {
    if (doc.needsPassword()) {
      doc.destroy();
      throw new PreflightError(
        'ENCRYPTED_PDF',
        'パスワード保護（暗号化）された PDF のため検版できません。',
        'セキュリティ設定（開くパスワード・暗号化）を解除した入稿用 PDF を書き出してから再度投入してください。',
      );
    }

    const pdfDoc = doc.asPDF();
    if (!pdfDoc) {
      doc.destroy();
      throw new PreflightError(
        'CORRUPTED_PDF',
        '有効な PDF 構造として認識できませんでした。',
        'PackEdge または Illustrator から PDF 形式で再書き出ししてください。',
      );
    }

    if (pdfDoc.countPages() <= 0) {
      pdfDoc.destroy();
      throw new PreflightError(
        'CORRUPTED_PDF',
        'PDF 内に有効なページが見つかりませんでした（破損または空の PDF です）。',
        '出力元のデータにページが含まれているか確認し、再書き出ししてください。',
      );
    }

    return pdfDoc;
  } catch (err) {
    if (err instanceof PreflightError) {
      throw err;
    }
    try {
      doc.destroy();
    } catch {
      // ignore double destroy
    }
    throw new PreflightError(
      'CORRUPTED_PDF',
      'PDF 内部構造の読み込み中にエラーが発生しました。',
      'ファイルが破損している可能性があります。再書き出ししてご確認ください。',
    );
  }
}

export function validatePageIndex(pageIndex: number, pageCount: number): void {
  if (pageIndex < 0 || pageIndex >= pageCount) {
    throw new PreflightError(
      'INVALID_PAGE_INDEX',
      `ページ番号が範囲外です（指定: ${pageIndex + 1}, 総ページ数: ${pageCount}）。`,
      '存在するページ番号を指定してください。',
    );
  }
}

export function computePageRenderScale(
  page: PDFPage,
  targetDpi: number,
  maxTotalPixels: number,
): { effectiveDpi: number; scale: number; wasDownscaled: boolean; width: number; height: number } {
  const mediaRect = page.getBounds('MediaBox');
  const widthPt = Math.max(1, mediaRect[2] - mediaRect[0]);
  const heightPt = Math.max(1, mediaRect[3] - mediaRect[1]);

  const rawScale = targetDpi / 72;
  const estimatedPixels = widthPt * rawScale * (heightPt * rawScale);

  let effectiveDpi = targetDpi;
  let wasDownscaled = false;
  if (estimatedPixels > maxTotalPixels) {
    const factor = Math.sqrt(maxTotalPixels / estimatedPixels);
    effectiveDpi = Math.max(1, targetDpi * factor);
    wasDownscaled = true;
  }

  const scale = effectiveDpi / 72;
  const width = Math.max(1, Math.ceil(widthPt * scale));
  const height = Math.max(1, Math.ceil(heightPt * scale));
  return { effectiveDpi, scale, wasDownscaled, width, height };
}

export interface InspectDocumentOptions {
  onProgress?: (progress: InspectionProgress) => void;
  /** 指定ページの分版データを呼び出し元へ再利用受け渡しする（2 重レンダリング回避） */
  captureSeparationPageIndex?: number;
  onCaptureSeparation?: (sepData: PageSeparationData) => void;
  /** 高精細再検査する対象ページ番号（0-based）。未指定時は全ページ 150 DPI 標準 */
  highResPageIndex?: number;
  targetDpi?: number;
}

/**
 * 検版エンジン主シーム: PDF / PDF 互換 .ai を検証・解析し、寸法・版分類・プリフライト指摘・サマリーを返す。
 */
export async function inspectDocument(
  input: InspectionInput,
  onProgressOrOptions?: ((progress: InspectionProgress) => void) | InspectDocumentOptions,
): Promise<DocumentInspectionResult> {
  const opts: InspectDocumentOptions =
    typeof onProgressOrOptions === 'function'
      ? { onProgress: onProgressOrOptions }
      : (onProgressOrOptions ?? {});
  const onProgress = opts.onProgress;
  onProgress?.({
    stage: 'validating',
    message: 'ファイル形式とサイズを検証しています...',
    percent: 10,
  });

  const sourceFormat = validateInspectionInput(input);
  const ruleConfig = mergeRuleConfig(input.ruleConfig);
  const manualOverrides = input.plateRoleOverrides ?? {};

  onProgress?.({
    stage: 'opening',
    message: 'MuPDF WASM でドキュメントを読み込んでいます...',
    percent: 25,
  });

  const pdfDoc = openValidatedPdfDocument(input.bytes);
  try {
    const eskoInks = extractEskoInksFromDocument(pdfDoc);
    const eskoInkMap = new Map<string, EskoInkEntry>();
    for (const ink of eskoInks) {
      eskoInkMap.set(ink.name.toLowerCase(), ink);
    }

    const pageCount = pdfDoc.countPages();
    const pages: PageGeometry[] = [];
    const allIssues: PreflightIssue[] = [];
    const allBarcodes: DetectedBarcode[] = [];
    const mergedRawPlates = new Map<string, RawPlateRecord>();

    for (let i = 0; i < pageCount; i += 1) {
      onProgress?.({
        stage: 'analyzing-pages',
        message: `ページ ${i + 1} / ${pageCount} の構造・フォント・画像・色空間を解析しています...`,
        percent: 30 + Math.round(((i + 1) / pageCount) * 35),
      });

      const page = pdfDoc.loadPage(i);
      try {
        if (i === 0 && sourceFormat === 'ai-pdf-compatible' && isIllustratorNoPdfPlaceholder(page)) {
          throw new PreflightError(
            'AI_WITHOUT_PDF_COMPATIBILITY',
            'この .ai ファイルには PDF 互換データが含まれていません（Illustrator のプレースホルダーのみです）。',
            'Adobe Illustrator でファイルを開き、保存オプションの「PDF 互換ファイルを作成」をオンにして再保存するか、PDF/X 形式で書き出してください。',
          );
        }

        const geometry = extractPageGeometry(page, i);
        pages.push(geometry);

        const structure = analyzePageStructure(
          page,
          geometry,
          ruleConfig,
          eskoInkMap,
          manualOverrides,
        );
        allIssues.push(...structure.issues);

        for (const rec of structure.plateRecords.values()) {
          mergePlateRecord(mergedRawPlates, rec);
        }
      } finally {
        page.destroy();
      }
    }

    const classifiedPlates = sortPlates(
      Array.from(mergedRawPlates.values()).map((raw) =>
        classifyPlate(raw, eskoInkMap, ruleConfig.keywordRules, manualOverrides),
      ),
    );

    // 版分類が確定したうえで、抜き型・白版・オーバープリントおよび最小線幅・アウトライン済み細線を全ページ解析する
    for (let i = 0; i < pageCount; i += 1) {
      const page = pdfDoc.loadPage(i);
      try {
        const opIssues = analyzePageOverprintAndSpecialPlates(
          page,
          pages[i],
          classifiedPlates,
          ruleConfig,
        );
        allIssues.push(...opIssues);

        const hairlineIssues = analyzePageHairlinesAndThinPaths(
          page,
          pages[i],
          classifiedPlates,
          ruleConfig,
        );
        allIssues.push(...hairlineIssues);

        // 分版ラスタライズ解析（表示中ページのみ 300 DPI 高精細可、他ページは常に 150 DPI 標準でメモリ保護）
        const phaseBase = 65 + Math.round((i / pageCount) * 30);
        const phaseSpan = Math.max(1, Math.round(30 / pageCount));
        onProgress?.({
          stage: 'analyzing-pages',
          message: `ページ ${i + 1} / ${pageCount} の総インキ量・網点を解析しています...`,
          percent: Math.min(94, phaseBase + Math.round(phaseSpan * 0.4)),
        });
        const pageDpi =
          opts.highResPageIndex === i ? (opts.targetDpi ?? DEFAULT_RENDER_DPI) : DEFAULT_RENDER_DPI;
        const sepData = renderPageSeparationsFromDoc(pdfDoc, i, classifiedPlates, {
          targetDpi: pageDpi,
        });
        const tacHalftoneIssues = analyzePageTacAndHalftone(
          sepData,
          pages[i],
          classifiedPlates,
          ruleConfig,
        );
        allIssues.push(...tacHalftoneIssues);

        onProgress?.({
          stage: 'analyzing-pages',
          message: `ページ ${i + 1} / ${pageCount} のバーコードを検査しています...`,
          percent: Math.min(95, phaseBase + phaseSpan),
        });
        // 大判ページで既に縮小済みの場合は同じ上限に当たるため冗長な再レンダリングをスキップする
        const highResScan =
          !sepData.wasDownscaled && sepData.effectiveDpi < 240
            ? renderArtworkScanSurfaceFromPage(page, classifiedPlates, 300)
            : undefined;
        const barcodeAnalysis = await analyzePageBarcodes(
          sepData,
          pages[i],
          classifiedPlates,
          ruleConfig,
          highResScan,
        );
        allBarcodes.push(...barcodeAnalysis.barcodes);
        allIssues.push(...barcodeAnalysis.issues);

        if (opts.captureSeparationPageIndex === i) {
          opts.onCaptureSeparation?.(sepData);
        }
      } finally {
        page.destroy();
      }
    }

    const plateIssues = buildPlateCountIssues(classifiedPlates, pageCount, ruleConfig);
    const issues = [...allIssues, ...plateIssues];
    const summary = buildInspectionSummary(issues, classifiedPlates);

    const versionNum = pdfDoc.getVersion();
    const pdfVersion =
      versionNum > 0 ? `${Math.floor(versionNum / 10)}.${versionNum % 10}` : null;

    return {
      fileName: input.fileName,
      fileSizeBytes: input.declaredSizeBytes ?? input.bytes.byteLength,
      sourceFormat,
      pdfVersion,
      creator: pdfDoc.getMetaData(mupdf.Document.META_INFO_CREATOR) ?? null,
      inspectedAt: new Date().toISOString(),
      pageCount,
      pages,
      plates: classifiedPlates,
      barcodes: allBarcodes,
      issues,
      summary,
      appliedRuleConfig: ruleConfig,
    };
  } finally {
    pdfDoc.destroy();
  }
}

/**
 * 指定ページを MuPDF WASM で白紙ベース不透明 RGBA 画像としてレンダリングする。
 */
export async function renderDocumentPage(
  bytes: Uint8Array,
  pageIndex: number,
  options: RenderPageOptions = {},
): Promise<RenderedPageImage> {
  const targetDpi = options.targetDpi ?? DEFAULT_RENDER_DPI;
  const maxTotalPixels = options.maxTotalPixels ?? DEFAULT_MAX_TOTAL_PIXELS;

  const pdfDoc = openValidatedPdfDocument(bytes);
  try {
    validatePageIndex(pageIndex, pdfDoc.countPages());

    const page = pdfDoc.loadPage(pageIndex);
    try {
      const { effectiveDpi, scale, wasDownscaled } = computePageRenderScale(
        page,
        targetDpi,
        maxTotalPixels,
      );
      const matrix = mupdf.Matrix.scale(scale, scale);
      const pixmap = page.toPixmap(
        matrix,
        mupdf.ColorSpace.DeviceRGB,
        false,
        true,
        undefined,
        'MediaBox',
      );
      try {
        const width = pixmap.getWidth();
        const height = pixmap.getHeight();
        const rgbPixels = pixmap.getPixels();
        const pixelCount = width * height;
        const rgba = new Uint8ClampedArray(pixelCount * 4);
        for (let p = 0; p < pixelCount; p += 1) {
          const src = p * 3;
          const dst = p * 4;
          rgba[dst] = rgbPixels[src];
          rgba[dst + 1] = rgbPixels[src + 1];
          rgba[dst + 2] = rgbPixels[src + 2];
          rgba[dst + 3] = 255;
        }
        return {
          pageIndex,
          width,
          height,
          effectiveDpi,
          wasDownscaled,
          rgba,
        };
      } finally {
        pixmap.destroy();
      }
    } finally {
      page.destroy();
    }
  } finally {
    pdfDoc.destroy();
  }
}

/**
 * 全ページの軽量サムネイル（長辺 maxEdgePx 以下、既定 120px）を生成する。
 * 各ページ終了時に必ず page / pixmap を destroy して WASM メモリを解放する。
 */
export async function renderDocumentThumbnails(
  bytes: Uint8Array,
  maxEdgePx = 120,
): Promise<PageThumbnail[]> {
  const safeMaxEdge = Math.max(16, Math.round(maxEdgePx));
  const pdfDoc = openValidatedPdfDocument(bytes);
  try {
    const pageCount = pdfDoc.countPages();
    const thumbnails: PageThumbnail[] = [];

    for (let i = 0; i < pageCount; i += 1) {
      const page = pdfDoc.loadPage(i);
      try {
        const mediaRect = page.getBounds('MediaBox');
        const widthPt = Math.max(1, mediaRect[2] - mediaRect[0]);
        const heightPt = Math.max(1, mediaRect[3] - mediaRect[1]);
        const scale = Math.min(safeMaxEdge / Math.max(widthPt, heightPt), 2);
        const matrix = mupdf.Matrix.scale(scale, scale);
        const pixmap = page.toPixmap(
          matrix,
          mupdf.ColorSpace.DeviceRGB,
          false,
          true,
          undefined,
          'MediaBox',
        );
        try {
          const width = pixmap.getWidth();
          const height = pixmap.getHeight();
          const rgbPixels = pixmap.getPixels();
          const pixelCount = width * height;
          const rgba = new Uint8ClampedArray(pixelCount * 4);
          for (let p = 0; p < pixelCount; p += 1) {
            const src = p * 3;
            const dst = p * 4;
            rgba[dst] = rgbPixels[src];
            rgba[dst + 1] = rgbPixels[src + 1];
            rgba[dst + 2] = rgbPixels[src + 2];
            rgba[dst + 3] = 255;
          }
          thumbnails.push({
            pageIndex: i,
            pageNumber: i + 1,
            width,
            height,
            rgba,
          });
        } finally {
          pixmap.destroy();
        }
      } finally {
        page.destroy();
      }
    }

    return thumbnails;
  } finally {
    pdfDoc.destroy();
  }
}

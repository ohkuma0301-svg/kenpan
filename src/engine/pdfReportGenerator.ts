import fontkit from '@pdf-lib/fontkit';
import mupdf from 'mupdf';
import { PDFDocument, PDFFont, PDFPage, rgb } from 'pdf-lib';
import notoSansJpFontUrl from '@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf?url';
import { openValidatedPdfDocument } from './preflightEngine';
import { PRINT_METHOD_LABELS } from './profiles';
import {
  CLASSIFICATION_SOURCE_LABELS,
  ISSUE_CATEGORY_LABELS,
  ISSUE_SEVERITY_LABELS,
  PLATE_ROLE_LABELS,
  formatBboxMm,
} from './reportGenerator';
import {
  CheckProfile,
  DocumentInspectionResult,
  PageGeometry,
  PreflightIssue,
} from './types';

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN = 36;
const CONTENT_WIDTH = A4_WIDTH - MARGIN * 2;
const FOOTER_SAFE_Y = 44;

let cachedFontBytesPromise: Promise<Uint8Array> | null = null;

/**
 * 同梱の日本語 TrueType フォント（Noto Sans JP Regular / OFL-1.1）を完全オフラインで読み込む。
 * Node.js（Vitest）ではローカル node_modules から、ブラウザ / Worker では同一オリジンバンドル URL から取得する。
 */
async function loadJapaneseFontBytes(): Promise<Uint8Array> {
  if (cachedFontBytesPromise) return cachedFontBytesPromise;

  cachedFontBytesPromise = (async () => {
    const maybeNodeProcess = (
      globalThis as unknown as {
        process?: { versions?: { node?: string } };
      }
    ).process;
    const isNode = Boolean(maybeNodeProcess?.versions?.node);

    if (isNode) {
      const fsMod = 'node:fs';
      const moduleMod = 'node:module';
      const fs = (await import(/* @vite-ignore */ fsMod)) as {
        readFileSync: (filePath: string) => Uint8Array;
      };
      const nodeModule = (await import(/* @vite-ignore */ moduleMod)) as {
        createRequire: (url: string) => { resolve: (id: string) => string };
      };
      const req = nodeModule.createRequire(import.meta.url);
      const fontPath = req.resolve(
        '@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf',
      );
      return new Uint8Array(fs.readFileSync(fontPath));
    }

    const resolvedUrl = (() => {
      try {
        if (typeof self !== 'undefined' && self.location?.href) {
          return new URL(notoSansJpFontUrl, self.location.href).href;
        }
      } catch {
        // fallback to raw asset URL
      }
      return notoSansJpFontUrl;
    })();

    const resp = await fetch(resolvedUrl, { credentials: 'same-origin' });
    if (!resp.ok) {
      throw new Error(`日本語レポートフォントの読み込みに失敗しました (HTTP ${resp.status})`);
    }
    return new Uint8Array(await resp.arrayBuffer());
  })().catch((err) => {
    cachedFontBytesPromise = null;
    throw err;
  });

  return cachedFontBytesPromise;
}

export interface PageReportSnapshot {
  pageNumber: number;
  width: number;
  height: number;
  pngBytes: Uint8Array;
}

/**
 * 全ページのレポート用プレビュー PNG を MuPDF WASM で直接生成する（長辺 maxEdgePx 以下）。
 */
export function renderPageReportSnapshots(
  pdfBytes: Uint8Array,
  maxEdgePx = 860,
): PageReportSnapshot[] {
  const safeMaxEdge = Math.max(120, Math.round(maxEdgePx));
  const pdfDoc = openValidatedPdfDocument(pdfBytes);
  try {
    const pageCount = pdfDoc.countPages();
    const snapshots: PageReportSnapshot[] = [];

    for (let i = 0; i < pageCount; i += 1) {
      const page = pdfDoc.loadPage(i);
      try {
        const mediaRect = page.getBounds('MediaBox');
        const widthPt = Math.max(1, mediaRect[2] - mediaRect[0]);
        const heightPt = Math.max(1, mediaRect[3] - mediaRect[1]);
        const scale = Math.min(safeMaxEdge / Math.max(widthPt, heightPt), 2.5);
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
          const pngBytes = new Uint8Array(pixmap.asPNG());
          snapshots.push({
            pageNumber: i + 1,
            width: pixmap.getWidth(),
            height: pixmap.getHeight(),
            pngBytes,
          });
        } finally {
          pixmap.destroy();
        }
      } finally {
        page.destroy();
      }
    }

    return snapshots;
  } finally {
    pdfDoc.destroy();
  }
}

function sanitizePdfText(text: string): string {
  // 制御文字（改行以外）を除去し、タブはスペースへ正規化
  return text.replace(/\r\n/g, '\n').replace(/\t/g, '  ').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

function safeTextWidth(font: PDFFont, text: string, size: number): number {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    return text.length * size * 0.7;
  }
}

function wrapText(font: PDFFont, rawText: string, fontSize: number, maxWidth: number): string[] {
  const cleaned = sanitizePdfText(rawText);
  const paragraphs = cleaned.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of Array.from(para)) {
      const candidate = current + ch;
      if (current.length > 0 && safeTextWidth(font, candidate, fontSize) > maxWidth) {
        lines.push(current);
        current = ch;
      } else {
        current = candidate;
      }
    }
    if (current.length > 0) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

function formatDateTimeJp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function statusLabelAndColor(status: DocumentInspectionResult['summary']['status']) {
  if (status === 'ng') {
    return {
      label: 'NG（要修正）',
      bg: rgb(0.95, 0.25, 0.35),
      text: rgb(1, 1, 1),
    };
  }
  if (status === 'warning') {
    return {
      label: '警告（要確認）',
      bg: rgb(0.92, 0.62, 0.08),
      text: rgb(1, 1, 1),
    };
  }
  return {
    label: 'OK（合格）',
    bg: rgb(0.08, 0.68, 0.45),
    text: rgb(1, 1, 1),
  };
}

function drawSafeText(
  page: PDFPage,
  font: PDFFont,
  text: string,
  x: number,
  y: number,
  size: number,
  color = rgb(0.12, 0.16, 0.22),
): void {
  const safe = sanitizePdfText(text).replace(/\n/g, ' ');
  if (!safe) return;
  try {
    page.drawText(safe, { x, y, size, font, color });
  } catch {
    // フォントに存在しない絵文字や特殊記号が混ざった場合は ASCII 相当へフォールバック
    const fallback = safe.replace(/[^\u0020-\u007E\u3000-\u30FF\u4E00-\u9FFF\uFF00-\uFFEF]/g, '?');
    if (fallback) {
      page.drawText(fallback, { x, y, size, font, color });
    }
  }
}

function drawPagePreviewWithMarkers(
  reportPage: PDFPage,
  font: PDFFont,
  embeddedPng: Awaited<ReturnType<PDFDocument['embedPng']>>,
  geometry: PageGeometry,
  numberedPageIssues: Array<{ number: number; issue: PreflightIssue }>,
  frameX: number,
  frameY: number,
  frameW: number,
  frameH: number,
): void {
  // 背景枠
  reportPage.drawRectangle({
    x: frameX,
    y: frameY,
    width: frameW,
    height: frameH,
    color: rgb(0.96, 0.97, 0.98),
    borderColor: rgb(0.8, 0.84, 0.89),
    borderWidth: 0.75,
  });

  const pad = 10;
  const availW = frameW - pad * 2;
  const availH = frameH - pad * 2;
  const scale = Math.min(availW / embeddedPng.width, availH / embeddedPng.height);
  const drawW = embeddedPng.width * scale;
  const drawH = embeddedPng.height * scale;
  const imgX = frameX + (frameW - drawW) / 2;
  const imgY = frameY + (frameH - drawH) / 2;

  reportPage.drawImage(embeddedPng, {
    x: imgX,
    y: imgY,
    width: drawW,
    height: drawH,
  });

  // ページ外枠線
  reportPage.drawRectangle({
    x: imgX,
    y: imgY,
    width: drawW,
    height: drawH,
    borderColor: rgb(0.65, 0.7, 0.76),
    borderWidth: 0.5,
  });

  const mediaW = Math.max(1, geometry.mediaBoxPt.x1 - geometry.mediaBoxPt.x0);
  const mediaH = Math.max(1, geometry.mediaBoxPt.y1 - geometry.mediaBoxPt.y0);
  const sx = drawW / mediaW;
  const sy = drawH / mediaH;

  const toPdfRect = (box: { x0: number; y0: number; x1: number; y1: number }) => {
    const rx = imgX + box.x0 * sx;
    const rw = Math.max(4, (box.x1 - box.x0) * sx);
    const rh = Math.max(4, (box.y1 - box.y0) * sy);
    // geometry / issue の bboxPt は左上原点、pdf-lib は左下原点のため Y 反転
    const ry = imgY + drawH - box.y1 * sy;
    return { x: rx, y: ry, width: rw, height: rh };
  };

  // BleedBox（ピンク枠）
  if (geometry.hasBleedBox) {
    const bleed = toPdfRect(geometry.bleedBoxPt);
    reportPage.drawRectangle({
      ...bleed,
      borderColor: rgb(0.92, 0.32, 0.6),
      borderWidth: 0.7,
      borderDashArray: [4, 2],
    });
  }

  // TrimBox（シアン枠）
  if (geometry.hasTrimBox) {
    const trim = toPdfRect(geometry.trimBoxPt);
    reportPage.drawRectangle({
      ...trim,
      borderColor: rgb(0.06, 0.68, 0.82),
      borderWidth: 0.8,
    });
  }

  // NG / 警告マーカー＆番号バッジ
  for (const { number, issue } of numberedPageIssues) {
    if (!issue.bboxPt) continue;
    const r = toPdfRect(issue.bboxPt);
    const isErr = issue.severity === 'error';
    const stroke = isErr ? rgb(0.9, 0.14, 0.25) : rgb(0.88, 0.56, 0.04);

    reportPage.drawRectangle({
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      color: stroke,
      opacity: 0.18,
      borderColor: stroke,
      borderWidth: 1.4,
    });

    const badgeLabel = `#${number}`;
    const badgeW = Math.max(16, safeTextWidth(font, badgeLabel, 7) + 6);
    const badgeH = 11;
    const badgeX = Math.min(imgX + drawW - badgeW, Math.max(imgX, r.x));
    const badgeY = Math.min(imgY + drawH - badgeH, r.y + r.height + 1);

    reportPage.drawRectangle({
      x: badgeX,
      y: badgeY,
      width: badgeW,
      height: badgeH,
      color: stroke,
    });
    drawSafeText(reportPage, font, badgeLabel, badgeX + 3, badgeY + 3, 7, rgb(1, 1, 1));
  }
}

export interface VisualPdfReportInput {
  pdfBytes: Uint8Array;
  result: DocumentInspectionResult;
  profile: CheckProfile;
  generatedAt?: string;
}

/**
 * 日本語フォント埋め込みビジュアル検版 PDF レポートを生成する。
 * - 1 ページ目: 表紙・基本情報・総合判定・使用版一覧・合格チェック一覧
 * - 2〜N+1 ページ目: 全ページの NG/警告マーカー付きプレビュー画像＋ページ概要
 * - 以降: 全指摘の詳細カード（番号・重要度・カテゴリ・実測値/基準値・座標・原因・修正ガイド）
 */
export async function generateVisualPdfReport(input: VisualPdfReportInput): Promise<Uint8Array> {
  const { pdfBytes, result, profile } = input;
  const generatedAt = input.generatedAt ?? new Date().toISOString();

  const [fontBytes, snapshots] = await Promise.all([
    loadJapaneseFontBytes(),
    Promise.resolve().then(() => renderPageReportSnapshots(pdfBytes, 860)),
  ]);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  pdfDoc.setTitle(`Kenpan 検版レポート - ${result.fileName}`);
  pdfDoc.setCreator('Kenpan パッケージ印刷適性チェック');
  pdfDoc.setProducer('Kenpan (pdf-lib)');

  // @pdf-lib/fontkit の TTF サブセット化は一部 CJK TTF の複合グリフ輪郭を破損するため、完全フォント埋め込みを使用する
  const font = await pdfDoc.embedFont(fontBytes, { subset: false });
  const numberedIssues = result.issues.map((issue, idx) => ({ number: idx + 1, issue }));

  // =========================================================
  // 1. 表紙・総合サマリーページ
  // =========================================================
  let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let cursorY = A4_HEIGHT - MARGIN;

  // ヘッダー帯
  page.drawRectangle({
    x: MARGIN,
    y: cursorY - 54,
    width: CONTENT_WIDTH,
    height: 54,
    color: rgb(0.08, 0.13, 0.22),
  });
  drawSafeText(
    page,
    font,
    'Kenpan パッケージ印刷適性チェック 検版レポート',
    MARGIN + 14,
    cursorY - 24,
    14,
    rgb(1, 1, 1),
  );
  drawSafeText(
    page,
    font,
    `レポート作成日時: ${formatDateTimeJp(generatedAt)}  |  ブラウザ完結ローカル生成`,
    MARGIN + 14,
    cursorY - 42,
    8.5,
    rgb(0.75, 0.83, 0.92),
  );

  const badge = statusLabelAndColor(result.summary.status);
  const statusW = 104;
  page.drawRectangle({
    x: MARGIN + CONTENT_WIDTH - statusW - 12,
    y: cursorY - 40,
    width: statusW,
    height: 26,
    color: badge.bg,
  });
  drawSafeText(
    page,
    font,
    badge.label,
    MARGIN + CONTENT_WIDTH - statusW - 4,
    cursorY - 31,
    10.5,
    badge.text,
  );

  cursorY -= 70;

  // 基本情報ボックス
  const metaRows: Array<[string, string]> = [
    ['対象ファイル名', result.fileName],
    [
      'ファイル情報',
      `${formatBytes(result.fileSizeBytes)} / ${result.pageCount} ページ / PDF ${result.pdfVersion ?? '不明'} (${result.sourceFormat === 'ai-pdf-compatible' ? 'PDF 互換 .ai' : 'PDF'})`,
    ],
    [
      '適用プロファイル',
      `${profile.name}（${PRINT_METHOD_LABELS[profile.printMethod]}）`,
    ],
    [
      '主要基準値',
      `塗り足し ${result.appliedRuleConfig.minBleedMm}mm / 画像 ${result.appliedRuleConfig.minImageDpi}dpi / 最小線幅 ${result.appliedRuleConfig.minLineWidthMm}mm / TAC上限 ${result.appliedRuleConfig.maxTacPercent}% / 版数上限 ${result.appliedRuleConfig.maxPlateCount}版`,
    ],
  ];

  const metaBoxH = metaRows.length * 19 + 14;
  page.drawRectangle({
    x: MARGIN,
    y: cursorY - metaBoxH,
    width: CONTENT_WIDTH,
    height: metaBoxH,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.84, 0.88, 0.92),
    borderWidth: 0.75,
  });

  let rowY = cursorY - 18;
  for (const [k, v] of metaRows) {
    drawSafeText(page, font, k, MARGIN + 10, rowY, 8.5, rgb(0.38, 0.44, 0.52));
    const wrappedVal = wrapText(font, v, 8.5, CONTENT_WIDTH - 120);
    drawSafeText(page, font, wrappedVal[0], MARGIN + 108, rowY, 8.5, rgb(0.1, 0.14, 0.2));
    rowY -= 19;
  }
  cursorY -= metaBoxH + 14;

  // 判定サマリーカード（5 列）
  const cards: Array<{ label: string; value: string; accent: ReturnType<typeof rgb> }> = [
    { label: 'NG（要修正）', value: `${result.summary.errorCount} 件`, accent: rgb(0.88, 0.16, 0.28) },
    { label: '警告（要確認）', value: `${result.summary.warningCount} 件`, accent: rgb(0.84, 0.52, 0.04) },
    { label: 'OK カテゴリ', value: `${result.summary.okCount} 項目`, accent: rgb(0.08, 0.62, 0.42) },
    { label: '印刷対象版数', value: `${result.summary.printablePlateCount} 版`, accent: rgb(0.12, 0.44, 0.76) },
    { label: '検出バーコード', value: `${result.barcodes.length} 件`, accent: rgb(0.36, 0.32, 0.74) },
  ];
  const cardGap = 8;
  const cardW = (CONTENT_WIDTH - cardGap * (cards.length - 1)) / cards.length;
  const cardH = 44;

  cards.forEach((c, idx) => {
    const cx = MARGIN + idx * (cardW + cardGap);
    page.drawRectangle({
      x: cx,
      y: cursorY - cardH,
      width: cardW,
      height: cardH,
      color: rgb(1, 1, 1),
      borderColor: rgb(0.84, 0.88, 0.92),
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: cx,
      y: cursorY - 4,
      width: cardW,
      height: 4,
      color: c.accent,
    });
    drawSafeText(page, font, c.label, cx + 7, cursorY - 17, 7.5, rgb(0.4, 0.46, 0.54));
    drawSafeText(page, font, c.value, cx + 7, cursorY - 35, 12, c.accent);
  });
  cursorY -= cardH + 18;

  // 使用版一覧テーブル
  drawSafeText(
    page,
    font,
    `使用版一覧（全 ${result.plates.length} 版・印刷対象 ${result.summary.printablePlateCount} 版）`,
    MARGIN,
    cursorY,
    10.5,
    rgb(0.1, 0.15, 0.24),
  );
  cursorY -= 14;

  const drawPlateTableHeader = (targetPage: PDFPage, y: number) => {
    targetPage.drawRectangle({
      x: MARGIN,
      y: y - 16,
      width: CONTENT_WIDTH,
      height: 16,
      color: rgb(0.92, 0.94, 0.97),
    });
    drawSafeText(targetPage, font, '版名', MARGIN + 6, y - 12, 8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '役割', MARGIN + 200, y - 12, 8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '識別方法', MARGIN + 335, y - 12, 8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '使用ページ', MARGIN + 430, y - 12, 8, rgb(0.25, 0.3, 0.38));
    return y - 18;
  };

  cursorY = drawPlateTableHeader(page, cursorY);

  for (const plate of result.plates) {
    if (cursorY < FOOTER_SAFE_Y + 24) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      cursorY = A4_HEIGHT - MARGIN;
      cursorY = drawPlateTableHeader(page, cursorY);
    }
    page.drawLine({
      start: { x: MARGIN, y: cursorY - 15 },
      end: { x: MARGIN + CONTENT_WIDTH, y: cursorY - 15 },
      thickness: 0.4,
      color: rgb(0.88, 0.9, 0.93),
    });
    // カラーチップ
    page.drawRectangle({
      x: MARGIN + 6,
      y: cursorY - 11,
      width: 7,
      height: 7,
      color: rgb(plate.previewRgb[0] / 255, plate.previewRgb[1] / 255, plate.previewRgb[2] / 255),
      borderColor: rgb(0.5, 0.5, 0.5),
      borderWidth: 0.4,
    });
    drawSafeText(page, font, plate.name.slice(0, 34), MARGIN + 18, cursorY - 11, 8);
    drawSafeText(page, font, PLATE_ROLE_LABELS[plate.role], MARGIN + 200, cursorY - 11, 8);
    drawSafeText(
      page,
      font,
      CLASSIFICATION_SOURCE_LABELS[plate.classificationSource],
      MARGIN + 335,
      cursorY - 11,
      8,
    );
    drawSafeText(
      page,
      font,
      plate.usedOnPages.map((p) => `P.${p}`).join(', '),
      MARGIN + 430,
      cursorY - 11,
      8,
    );
    cursorY -= 16;
  }

  cursorY -= 14;

  // 合格（OK）チェック一覧
  if (result.summary.passedChecks.length > 0) {
    if (cursorY < FOOTER_SAFE_Y + 60) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      cursorY = A4_HEIGHT - MARGIN;
    }
    drawSafeText(
      page,
      font,
      `合格（OK）チェック項目（${result.summary.passedChecks.length} 項目）`,
      MARGIN,
      cursorY,
      10,
      rgb(0.06, 0.5, 0.34),
    );
    cursorY -= 15;
    for (const chk of result.summary.passedChecks) {
      if (cursorY < FOOTER_SAFE_Y + 20) {
        page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
        cursorY = A4_HEIGHT - MARGIN;
      }
      drawSafeText(page, font, `・${chk.title}: ${chk.detail}`, MARGIN + 4, cursorY, 7.8, rgb(0.18, 0.32, 0.26));
      cursorY -= 13;
    }
  }

  // =========================================================
  // 2. 全ページのビジュアルプレビュー＆マーカーページ
  // =========================================================
  const snapshotMap = new Map(snapshots.map((s) => [s.pageNumber, s]));

  for (const geom of result.pages) {
    const previewPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    let py = A4_HEIGHT - MARGIN;

    const pageNumberedIssues = numberedIssues.filter((x) => x.issue.pageNumber === geom.pageNumber);
    const pageErrors = pageNumberedIssues.filter((x) => x.issue.severity === 'error').length;
    const pageWarnings = pageNumberedIssues.filter((x) => x.issue.severity === 'warning').length;

    drawSafeText(
      previewPage,
      font,
      `ページ ${geom.pageNumber} / ${result.pageCount} プレビュー（NG: ${pageErrors} 件 / 警告: ${pageWarnings} 件）`,
      MARGIN,
      py - 12,
      11.5,
      rgb(0.08, 0.13, 0.22),
    );
    drawSafeText(
      previewPage,
      font,
      `仕上がり: ${geom.trimSizeMm.width.toFixed(1)}×${geom.trimSizeMm.height.toFixed(1)} mm  |  塗り足し(上下左右): ${geom.bleedMarginsMm.top.toFixed(1)} / ${geom.bleedMarginsMm.bottom.toFixed(1)} / ${geom.bleedMarginsMm.left.toFixed(1)} / ${geom.bleedMarginsMm.right.toFixed(1)} mm`,
      MARGIN,
      py - 27,
      8,
      rgb(0.38, 0.44, 0.52),
    );
    py -= 36;

    const snap = snapshotMap.get(geom.pageNumber);
    const previewFrameH = 510;
    if (snap) {
      const embeddedPng = await pdfDoc.embedPng(snap.pngBytes);
      drawPagePreviewWithMarkers(
        previewPage,
        font,
        embeddedPng,
        geom,
        pageNumberedIssues,
        MARGIN,
        py - previewFrameH,
        CONTENT_WIDTH,
        previewFrameH,
      );
    }
    py -= previewFrameH + 14;

    // 凡例
    drawSafeText(
      previewPage,
      font,
      '凡例: [水色枠] 仕上がり (TrimBox)   [桃色破線] 塗り足し (BleedBox)   [赤枠 #番号] NG 指摘   [黄枠 #番号] 警告指摘',
      MARGIN,
      py,
      7.5,
      rgb(0.4, 0.46, 0.54),
    );
    py -= 16;

    // 該当ページの指摘クイック一覧（最大 10 件表示、全件は後続の詳細ページへ）
    const pageBarcodes = result.barcodes.filter((b) => b.pageNumber === geom.pageNumber);
    if (pageBarcodes.length > 0 && py > FOOTER_SAFE_Y + 30) {
      const bcText = pageBarcodes
        .map(
          (b) =>
            `${b.format}: ${b.text} (${b.widthMm.toFixed(1)}×${b.heightMm.toFixed(1)}mm / ${b.usedArtworkPlates.map((p) => `${p.plateName}${p.percent}%`).join('+')})`,
        )
        .join('  |  ');
      const wrappedBc = wrapText(font, `検出バーコード: ${bcText}`, 7.5, CONTENT_WIDTH);
      for (const line of wrappedBc.slice(0, 2)) {
        drawSafeText(previewPage, font, line, MARGIN, py, 7.5, rgb(0.14, 0.34, 0.6));
        py -= 11;
      }
      py -= 4;
    }

    if (pageNumberedIssues.length === 0) {
      drawSafeText(
        previewPage,
        font,
        'このページでは NG・警告は検出されませんでした。',
        MARGIN,
        py,
        8.5,
        rgb(0.08, 0.56, 0.36),
      );
    } else {
      for (const { number, issue } of pageNumberedIssues.slice(0, 10)) {
        if (py < FOOTER_SAFE_Y + 14) break;
        const sevColor =
          issue.severity === 'error' ? rgb(0.84, 0.14, 0.25) : rgb(0.78, 0.48, 0.04);
        const summaryLine = `#${number} [${ISSUE_SEVERITY_LABELS[issue.severity]}] ${ISSUE_CATEGORY_LABELS[issue.category]}: ${issue.title}${issue.measuredValue ? `（実測: ${issue.measuredValue}）` : ''}`;
        const truncated = wrapText(font, summaryLine, 7.8, CONTENT_WIDTH)[0];
        drawSafeText(previewPage, font, truncated, MARGIN, py, 7.8, sevColor);
        py -= 12.5;
      }
      if (pageNumberedIssues.length > 10) {
        drawSafeText(
          previewPage,
          font,
          `…ほか ${pageNumberedIssues.length - 10} 件（全件の詳細は次ページ以降の「指摘詳細一覧」を参照）`,
          MARGIN,
          py,
          7.5,
          rgb(0.45, 0.5, 0.58),
        );
      }
    }
  }

  // =========================================================
  // 3. 指摘詳細一覧ページ（全件・自動改ページ）
  // =========================================================
  if (numberedIssues.length > 0) {
    let detailPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    let dy = A4_HEIGHT - MARGIN;

    const drawDetailHeader = (targetPage: PDFPage, y: number) => {
      drawSafeText(
        targetPage,
        font,
        `指摘詳細一覧（全 ${numberedIssues.length} 件）`,
        MARGIN,
        y - 12,
        11.5,
        rgb(0.08, 0.13, 0.22),
      );
      targetPage.drawLine({
        start: { x: MARGIN, y: y - 18 },
        end: { x: MARGIN + CONTENT_WIDTH, y: y - 18 },
        thickness: 0.8,
        color: rgb(0.2, 0.3, 0.45),
      });
      return y - 28;
    };

    dy = drawDetailHeader(detailPage, dy);

    for (const { number, issue } of numberedIssues) {
      const titleText = `#${number}  [${ISSUE_SEVERITY_LABELS[issue.severity]}]  P.${issue.pageNumber}  ${ISSUE_CATEGORY_LABELS[issue.category]} — ${issue.title}`;
      const metaParts = [
        issue.measuredValue ? `実測値: ${issue.measuredValue}` : null,
        issue.thresholdValue ? `基準値: ${issue.thresholdValue}` : null,
        issue.bboxPt ? `座標: ${formatBboxMm(issue.bboxPt)}` : null,
      ].filter(Boolean);
      const metaLine = metaParts.join('  /  ');

      const titleLines = wrapText(font, titleText, 8.8, CONTENT_WIDTH - 16);
      const metaLines = metaLine ? wrapText(font, metaLine, 7.6, CONTENT_WIDTH - 16) : [];
      const detailLines = wrapText(font, `原因・詳細: ${issue.detail}`, 7.8, CONTENT_WIDTH - 16);
      const recLines = wrapText(font, `修正ガイド: ${issue.recommendation}`, 7.8, CONTENT_WIDTH - 16);

      const cardHeight =
        10 +
        titleLines.length * 12 +
        metaLines.length * 10.5 +
        detailLines.length * 11 +
        recLines.length * 11 +
        10;

      if (dy - cardHeight < FOOTER_SAFE_Y) {
        detailPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
        dy = drawDetailHeader(detailPage, A4_HEIGHT - MARGIN);
      }

      const isErr = issue.severity === 'error';
      const accent = isErr ? rgb(0.88, 0.16, 0.28) : rgb(0.84, 0.52, 0.04);

      detailPage.drawRectangle({
        x: MARGIN,
        y: dy - cardHeight,
        width: CONTENT_WIDTH,
        height: cardHeight,
        color: rgb(0.99, 0.99, 1),
        borderColor: rgb(0.84, 0.88, 0.92),
        borderWidth: 0.6,
      });
      detailPage.drawRectangle({
        x: MARGIN,
        y: dy - cardHeight,
        width: 3.5,
        height: cardHeight,
        color: accent,
      });

      let ty = dy - 13;
      for (const line of titleLines) {
        drawSafeText(detailPage, font, line, MARGIN + 10, ty, 8.8, accent);
        ty -= 12;
      }
      for (const line of metaLines) {
        drawSafeText(detailPage, font, line, MARGIN + 10, ty, 7.6, rgb(0.36, 0.42, 0.5));
        ty -= 10.5;
      }
      for (const line of detailLines) {
        drawSafeText(detailPage, font, line, MARGIN + 10, ty, 7.8, rgb(0.14, 0.18, 0.25));
        ty -= 11;
      }
      for (const line of recLines) {
        drawSafeText(detailPage, font, line, MARGIN + 10, ty, 7.8, rgb(0.08, 0.34, 0.58));
        ty -= 11;
      }

      dy -= cardHeight + 8;
    }
  }

  // =========================================================
  // 4. 全ページ共通フッター（ページ番号）
  // =========================================================
  const allPages = pdfDoc.getPages();
  const totalPages = allPages.length;
  allPages.forEach((p, idx) => {
    p.drawLine({
      start: { x: MARGIN, y: 30 },
      end: { x: MARGIN + CONTENT_WIDTH, y: 30 },
      thickness: 0.4,
      color: rgb(0.84, 0.88, 0.92),
    });
    drawSafeText(
      p,
      font,
      `Kenpan 検版レポート — ${result.fileName}`,
      MARGIN,
      18,
      7.5,
      rgb(0.45, 0.5, 0.58),
    );
    const pageLabel = `${idx + 1} / ${totalPages}`;
    const labelW = safeTextWidth(font, pageLabel, 7.5);
    drawSafeText(
      p,
      font,
      pageLabel,
      MARGIN + CONTENT_WIDTH - labelW,
      18,
      7.5,
      rgb(0.45, 0.5, 0.58),
    );
  });

  return pdfDoc.save();
}

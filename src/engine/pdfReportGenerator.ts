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
  IssueSeverity,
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

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function sanitizePdfText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

/**
 * フォントでエンコードできない絵文字やサロゲートペア・未収録文字を事前に '?' へ置換する。
 */
function sanitizeForFont(font: PDFFont, raw: string): string {
  const cleaned = sanitizePdfText(raw);
  try {
    font.widthOfTextAtSize(cleaned, 10);
    return cleaned;
  } catch {
    const chars: string[] = [];
    for (const ch of Array.from(cleaned)) {
      if (ch === '\n') {
        chars.push(ch);
        continue;
      }
      try {
        font.widthOfTextAtSize(ch, 10);
        chars.push(ch);
      } catch {
        chars.push('?');
      }
    }
    return chars.join('');
  }
}

function safeTextWidth(font: PDFFont, text: string, size: number): number {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    return Array.from(text).length * size * 0.95;
  }
}

function truncateTextToWidth(
  font: PDFFont,
  rawText: string,
  fontSize: number,
  maxWidth: number,
): string {
  const safe = sanitizeForFont(font, rawText).replace(/\n/g, ' ');
  if (safeTextWidth(font, safe, fontSize) <= maxWidth) {
    return safe;
  }
  const ellipsis = '…';
  const ellipsisW = safeTextWidth(font, ellipsis, fontSize);
  let out = '';
  for (const ch of Array.from(safe)) {
    const candidate = out + ch;
    if (safeTextWidth(font, candidate, fontSize) + ellipsisW > maxWidth) {
      break;
    }
    out = candidate;
  }
  return out + ellipsis;
}

function wrapText(font: PDFFont, rawText: string, fontSize: number, maxWidth: number): string[] {
  const cleaned = sanitizeForFont(font, rawText);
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

/** 連続ページ番号をコンパクト表現（例: P.1-3, P.5）へ圧縮する */
function formatCompactPageList(pages: readonly number[]): string {
  if (pages.length === 0) return '-';
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? `P.${start}` : `P.${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  parts.push(start === prev ? `P.${start}` : `P.${start}-${prev}`);
  return parts.join(', ');
}

function severityAccentColor(severity: IssueSeverity) {
  if (severity === 'error') return rgb(0.88, 0.16, 0.28);
  if (severity === 'warning') return rgb(0.84, 0.52, 0.04);
  return rgb(0.12, 0.44, 0.76);
}

function statusLabelAndColor(status: DocumentInspectionResult['summary']['status']) {
  if (status === 'ng') {
    return {
      label: 'NG（要修正）',
      bg: rgb(0.92, 0.22, 0.32),
      text: rgb(1, 1, 1),
    };
  }
  if (status === 'warning') {
    return {
      label: '警告（要確認）',
      bg: rgb(0.88, 0.58, 0.06),
      text: rgb(1, 1, 1),
    };
  }
  return {
    label: 'OK（合格）',
    bg: rgb(0.08, 0.65, 0.44),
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
  const safe = sanitizeForFont(font, text).replace(/\n/g, ' ');
  if (!safe) return;
  try {
    page.drawText(safe, { x, y, size, font, color });
  } catch {
    try {
      const asciiFallback = safe.replace(/[^\u0020-\u007E]/g, '?');
      if (asciiFallback) {
        page.drawText(asciiFallback, { x, y, size, font, color });
      }
    } catch {
      // 絶対に PDF 生成全体を落とさない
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
  const availW = Math.max(1, frameW - pad * 2);
  const availH = Math.max(1, frameH - pad * 2);
  const imgNaturalW = Math.max(1, embeddedPng.width);
  const imgNaturalH = Math.max(1, embeddedPng.height);
  const scale = Math.min(availW / imgNaturalW, availH / imgNaturalH);
  const drawW = imgNaturalW * scale;
  const drawH = imgNaturalH * scale;
  const imgX = frameX + (frameW - drawW) / 2;
  const imgY = frameY + (frameH - drawH) / 2;

  reportPage.drawImage(embeddedPng, {
    x: imgX,
    y: imgY,
    width: drawW,
    height: drawH,
  });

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

  /** MediaBox 上原点 pt 座標をプレビュー画像枠内へ正規化＆クリップして PDF 下原点座標へ変換 */
  const toClampedPdfRect = (box: { x0: number; y0: number; x1: number; y1: number }) => {
    const bx0 = Math.max(0, Math.min(mediaW, Math.min(box.x0, box.x1)));
    const bx1 = Math.max(0, Math.min(mediaW, Math.max(box.x0, box.x1)));
    const by0 = Math.max(0, Math.min(mediaH, Math.min(box.y0, box.y1)));
    const by1 = Math.max(0, Math.min(mediaH, Math.max(box.y0, box.y1)));

    const rawW = (bx1 - bx0) * sx;
    const rawH = (by1 - by0) * sy;
    const rw = Math.min(drawW, Math.max(4, rawW));
    const rh = Math.min(drawH, Math.max(4, rawH));

    const centerX = imgX + ((bx0 + bx1) / 2) * sx;
    const centerY = imgY + drawH - ((by0 + by1) / 2) * sy;
    const rx = Math.max(imgX, Math.min(imgX + drawW - rw, centerX - rw / 2));
    const ry = Math.max(imgY, Math.min(imgY + drawH - rh, centerY - rh / 2));
    return { x: rx, y: ry, width: rw, height: rh };
  };

  if (geometry.hasBleedBox) {
    const bleed = toClampedPdfRect(geometry.bleedBoxPt);
    reportPage.drawRectangle({
      ...bleed,
      borderColor: rgb(0.92, 0.32, 0.6),
      borderWidth: 0.7,
      borderDashArray: [4, 2],
    });
  }

  if (geometry.hasTrimBox) {
    const trim = toClampedPdfRect(geometry.trimBoxPt);
    reportPage.drawRectangle({
      ...trim,
      borderColor: rgb(0.06, 0.68, 0.82),
      borderWidth: 0.8,
    });
  }

  for (const { number, issue } of numberedPageIssues) {
    if (!issue.bboxPt) continue;
    const r = toClampedPdfRect(issue.bboxPt);
    const stroke = severityAccentColor(issue.severity);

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
    const badgeX = Math.max(imgX, Math.min(imgX + drawW - badgeW, r.x));
    const badgeY = Math.max(imgY, Math.min(imgY + drawH - badgeH, r.y + r.height + 1));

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

interface DetailLineItem {
  text: string;
  size: number;
  lineStep: number;
  color: ReturnType<typeof rgb>;
}

/**
 * 日本語フォント埋め込みビジュアル検版 PDF レポートを生成する。
 * - 表紙・総合サマリー（基本情報・検査日時・判定カード・全ページサマリー・使用版一覧・合格チェック一覧）
 * - 全ページの NG/警告マーカー付きプレビュー画像ページ
 * - 全指摘の詳細カード一覧（極長カードでも行単位で安全に改ページ分割）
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

  // @pdf-lib/fontkit の TTF サブセット化は一部 CJK TTF の複合グリフ輪郭を破損するため完全フォント埋め込みを使用
  const font = await pdfDoc.embedFont(fontBytes, { subset: false });
  const numberedIssues = result.issues.map((issue, idx) => ({ number: idx + 1, issue }));

  // =========================================================
  // 1. 表紙・総合サマリーページ
  // =========================================================
  let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  let cursorY = A4_HEIGHT - MARGIN;

  const ensureSpace = (neededHeight: number): void => {
    if (cursorY - neededHeight < FOOTER_SAFE_Y) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      cursorY = A4_HEIGHT - MARGIN;
    }
  };

  // ヘッダー帯
  page.drawRectangle({
    x: MARGIN,
    y: cursorY - 56,
    width: CONTENT_WIDTH,
    height: 56,
    color: rgb(0.08, 0.13, 0.22),
  });
  drawSafeText(
    page,
    font,
    'Kenpan パッケージ印刷適性チェック 検版レポート',
    MARGIN + 14,
    cursorY - 24,
    13.5,
    rgb(1, 1, 1),
  );
  drawSafeText(
    page,
    font,
    `検査日時: ${formatDateTimeJp(result.inspectedAt)}  |  レポート出力: ${formatDateTimeJp(generatedAt)}`,
    MARGIN + 14,
    cursorY - 43,
    8.2,
    rgb(0.75, 0.83, 0.92),
  );

  const badge = statusLabelAndColor(result.summary.status);
  const statusW = 104;
  page.drawRectangle({
    x: MARGIN + CONTENT_WIDTH - statusW - 12,
    y: cursorY - 41,
    width: statusW,
    height: 26,
    color: badge.bg,
  });
  drawSafeText(
    page,
    font,
    badge.label,
    MARGIN + CONTENT_WIDTH - statusW - 4,
    cursorY - 32,
    10.5,
    badge.text,
  );

  cursorY -= 68;

  // 基本情報ボックス（全行折り返し＋動的高さ）
  const metaRows: Array<[string, string]> = [
    ['対象ファイル名', result.fileName],
    [
      'ファイル情報',
      `${formatBytes(result.fileSizeBytes)} / ${result.pageCount} ページ / PDF ${result.pdfVersion ?? '不明'} (${result.sourceFormat === 'ai-pdf-compatible' ? 'PDF 互換 .ai' : 'PDF'})`,
    ],
    ['検査日時', formatDateTimeJp(result.inspectedAt)],
    ['適用プロファイル', `${profile.name}（${PRINT_METHOD_LABELS[profile.printMethod]}）`],
    [
      '主要基準値',
      `塗り足し ${result.appliedRuleConfig.minBleedMm}mm / 画像 ${result.appliedRuleConfig.minImageDpi}dpi / 最小線幅 ${result.appliedRuleConfig.minLineWidthMm}mm / TAC上限 ${result.appliedRuleConfig.maxTacPercent}% / 版数上限 ${result.appliedRuleConfig.maxPlateCount}版`,
    ],
  ];

  const metaValWidth = CONTENT_WIDTH - 122;
  const wrappedMetaRows = metaRows.map(([k, v]) => ({
    key: k,
    lines: wrapText(font, v, 8.2, metaValWidth),
  }));
  const metaLineStep = 12;
  const metaRowGap = 5;
  const metaBoxH =
    14 +
    wrappedMetaRows.reduce((acc, r) => acc + r.lines.length * metaLineStep + metaRowGap, 0);

  page.drawRectangle({
    x: MARGIN,
    y: cursorY - metaBoxH,
    width: CONTENT_WIDTH,
    height: metaBoxH,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.84, 0.88, 0.92),
    borderWidth: 0.75,
  });

  let rowY = cursorY - 16;
  for (const row of wrappedMetaRows) {
    drawSafeText(page, font, row.key, MARGIN + 10, rowY, 8.2, rgb(0.38, 0.44, 0.52));
    for (const line of row.lines) {
      drawSafeText(page, font, line, MARGIN + 108, rowY, 8.2, rgb(0.1, 0.14, 0.2));
      rowY -= metaLineStep;
    }
    rowY -= metaRowGap;
  }
  cursorY -= metaBoxH + 12;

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
  const cardH = 42;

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
    drawSafeText(page, font, c.label, cx + 7, cursorY - 16, 7.5, rgb(0.4, 0.46, 0.54));
    drawSafeText(page, font, c.value, cx + 7, cursorY - 34, 11.5, c.accent);
  });
  cursorY -= cardH + 16;

  // 全ページサマリーテーブル（多ページ含む全ページの判定・寸法一覧）
  ensureSpace(46);
  drawSafeText(
    page,
    font,
    `全ページサマリー（全 ${result.pageCount} ページ）`,
    MARGIN,
    cursorY,
    10,
    rgb(0.1, 0.15, 0.24),
  );
  cursorY -= 13;

  const drawPageSummaryHeader = (targetPage: PDFPage, y: number) => {
    targetPage.drawRectangle({
      x: MARGIN,
      y: y - 16,
      width: CONTENT_WIDTH,
      height: 16,
      color: rgb(0.92, 0.94, 0.97),
    });
    drawSafeText(targetPage, font, 'ページ', MARGIN + 6, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '判定', MARGIN + 58, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, 'NG / 警告', MARGIN + 132, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '仕上がりサイズ', MARGIN + 225, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '塗り足し (上下左右)', MARGIN + 355, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    return y - 18;
  };

  cursorY = drawPageSummaryHeader(page, cursorY);

  for (const geom of result.pages) {
    if (cursorY < FOOTER_SAFE_Y + 20) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      cursorY = A4_HEIGHT - MARGIN;
      cursorY = drawPageSummaryHeader(page, cursorY);
    }
    const pIssues = result.issues.filter((i) => i.pageNumber === geom.pageNumber);
    const pErr = pIssues.filter((i) => i.severity === 'error').length;
    const pWarn = pIssues.filter((i) => i.severity === 'warning').length;
    const pStatus = pErr > 0 ? 'ng' : pWarn > 0 ? 'warning' : 'ok';
    const pStatusMeta = statusLabelAndColor(pStatus);

    page.drawLine({
      start: { x: MARGIN, y: cursorY - 14 },
      end: { x: MARGIN + CONTENT_WIDTH, y: cursorY - 14 },
      thickness: 0.4,
      color: rgb(0.88, 0.9, 0.93),
    });
    drawSafeText(page, font, `P.${geom.pageNumber}`, MARGIN + 6, cursorY - 11, 7.8);
    drawSafeText(page, font, pStatusMeta.label, MARGIN + 58, cursorY - 11, 7.8, pStatusMeta.bg);
    drawSafeText(page, font, `NG ${pErr} / 警告 ${pWarn}`, MARGIN + 132, cursorY - 11, 7.8);
    drawSafeText(
      page,
      font,
      `${geom.trimSizeMm.width.toFixed(1)}×${geom.trimSizeMm.height.toFixed(1)} mm`,
      MARGIN + 225,
      cursorY - 11,
      7.8,
    );
    const bleedStr = geom.hasBleedBox
      ? `${geom.bleedMarginsMm.top.toFixed(1)}/${geom.bleedMarginsMm.bottom.toFixed(1)}/${geom.bleedMarginsMm.left.toFixed(1)}/${geom.bleedMarginsMm.right.toFixed(1)} mm`
      : '未設定（BleedBox なし）';
    drawSafeText(
      page,
      font,
      truncateTextToWidth(font, bleedStr, 7.8, CONTENT_WIDTH - 360),
      MARGIN + 355,
      cursorY - 11,
      7.8,
    );
    cursorY -= 15;
  }

  cursorY -= 14;

  // 使用版一覧テーブル
  ensureSpace(46);
  drawSafeText(
    page,
    font,
    `使用版一覧（全 ${result.plates.length} 版・印刷対象 ${result.summary.printablePlateCount} 版）`,
    MARGIN,
    cursorY,
    10,
    rgb(0.1, 0.15, 0.24),
  );
  cursorY -= 13;

  const drawPlateTableHeader = (targetPage: PDFPage, y: number) => {
    targetPage.drawRectangle({
      x: MARGIN,
      y: y - 16,
      width: CONTENT_WIDTH,
      height: 16,
      color: rgb(0.92, 0.94, 0.97),
    });
    drawSafeText(targetPage, font, '版名', MARGIN + 6, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '役割', MARGIN + 200, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '識別方法', MARGIN + 335, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    drawSafeText(targetPage, font, '使用ページ', MARGIN + 430, y - 12, 7.8, rgb(0.25, 0.3, 0.38));
    return y - 18;
  };

  cursorY = drawPlateTableHeader(page, cursorY);

  for (const plate of result.plates) {
    if (cursorY < FOOTER_SAFE_Y + 20) {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      cursorY = A4_HEIGHT - MARGIN;
      cursorY = drawPlateTableHeader(page, cursorY);
    }
    page.drawLine({
      start: { x: MARGIN, y: cursorY - 14 },
      end: { x: MARGIN + CONTENT_WIDTH, y: cursorY - 14 },
      thickness: 0.4,
      color: rgb(0.88, 0.9, 0.93),
    });
    page.drawRectangle({
      x: MARGIN + 6,
      y: cursorY - 11,
      width: 7,
      height: 7,
      color: rgb(
        clamp01(plate.previewRgb[0] / 255),
        clamp01(plate.previewRgb[1] / 255),
        clamp01(plate.previewRgb[2] / 255),
      ),
      borderColor: rgb(0.5, 0.5, 0.5),
      borderWidth: 0.4,
    });
    drawSafeText(
      page,
      font,
      truncateTextToWidth(font, plate.name, 7.8, 174),
      MARGIN + 18,
      cursorY - 11,
      7.8,
    );
    drawSafeText(
      page,
      font,
      truncateTextToWidth(font, PLATE_ROLE_LABELS[plate.role], 7.8, 128),
      MARGIN + 200,
      cursorY - 11,
      7.8,
    );
    drawSafeText(
      page,
      font,
      truncateTextToWidth(font, CLASSIFICATION_SOURCE_LABELS[plate.classificationSource], 7.8, 88),
      MARGIN + 335,
      cursorY - 11,
      7.8,
    );
    drawSafeText(
      page,
      font,
      truncateTextToWidth(font, formatCompactPageList(plate.usedOnPages), 7.8, CONTENT_WIDTH - 434),
      MARGIN + 430,
      cursorY - 11,
      7.8,
    );
    cursorY -= 15;
  }

  cursorY -= 14;

  // 合格（OK）チェック一覧（全行折り返し＋改ページ対応）
  if (result.summary.passedChecks.length > 0) {
    ensureSpace(34);
    drawSafeText(
      page,
      font,
      `合格（OK）チェック項目（${result.summary.passedChecks.length} 項目）`,
      MARGIN,
      cursorY,
      9.8,
      rgb(0.06, 0.5, 0.34),
    );
    cursorY -= 14;
    for (const chk of result.summary.passedChecks) {
      const chkLines = wrapText(font, `・${chk.title}: ${chk.detail}`, 7.6, CONTENT_WIDTH - 6);
      for (const line of chkLines) {
        if (cursorY < FOOTER_SAFE_Y + 14) {
          page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
          cursorY = A4_HEIGHT - MARGIN;
        }
        drawSafeText(page, font, line, MARGIN + 4, cursorY, 7.6, rgb(0.18, 0.32, 0.26));
        cursorY -= 11.5;
      }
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
    const pageInfos = pageNumberedIssues.filter((x) => x.issue.severity === 'info').length;
    const infoSuffix = pageInfos > 0 ? ` / 情報: ${pageInfos} 件` : '';

    drawSafeText(
      previewPage,
      font,
      `ページ ${geom.pageNumber} / ${result.pageCount} プレビュー（NG: ${pageErrors} 件 / 警告: ${pageWarnings} 件${infoSuffix}）`,
      MARGIN,
      py - 12,
      11.5,
      rgb(0.08, 0.13, 0.22),
    );
    const bleedInfo = geom.hasBleedBox
      ? `塗り足し(上下左右): ${geom.bleedMarginsMm.top.toFixed(1)} / ${geom.bleedMarginsMm.bottom.toFixed(1)} / ${geom.bleedMarginsMm.left.toFixed(1)} / ${geom.bleedMarginsMm.right.toFixed(1)} mm`
      : '塗り足し: 未設定（BleedBox なし）';
    drawSafeText(
      previewPage,
      font,
      `仕上がり: ${geom.trimSizeMm.width.toFixed(1)}×${geom.trimSizeMm.height.toFixed(1)} mm  |  ${bleedInfo}`,
      MARGIN,
      py - 27,
      8,
      rgb(0.38, 0.44, 0.52),
    );
    py -= 36;

    const snap = snapshotMap.get(geom.pageNumber);
    const previewFrameH = 500;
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
      7.4,
      rgb(0.4, 0.46, 0.54),
    );
    py -= 15;

    const pageBarcodes = result.barcodes.filter((b) => b.pageNumber === geom.pageNumber);
    if (pageBarcodes.length > 0 && py > FOOTER_SAFE_Y + 34) {
      const bcText = pageBarcodes
        .map(
          (b) =>
            `${b.format}: ${b.text} (${b.widthMm.toFixed(1)}×${b.heightMm.toFixed(1)}mm / ${b.usedArtworkPlates.map((p) => `${p.plateName}${p.percent}%`).join('+')})`,
        )
        .join('  |  ');
      const wrappedBc = wrapText(font, `検出バーコード: ${bcText}`, 7.4, CONTENT_WIDTH);
      for (const line of wrappedBc.slice(0, 2)) {
        if (py < FOOTER_SAFE_Y + 26) break;
        drawSafeText(previewPage, font, line, MARGIN, py, 7.4, rgb(0.14, 0.34, 0.6));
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
        8.4,
        rgb(0.08, 0.56, 0.36),
      );
    } else {
      // 省略注記 1 行分（13pt）を常に確保しつつ描画可能な件数を厳密にカウント
      let shownCount = 0;
      const maxQuickItems = 10;
      for (let idx = 0; idx < pageNumberedIssues.length && shownCount < maxQuickItems; idx += 1) {
        const hasMoreAfterThis = idx + 1 < pageNumberedIssues.length;
        const minRequiredY = hasMoreAfterThis ? FOOTER_SAFE_Y + 25 : FOOTER_SAFE_Y + 12;
        if (py < minRequiredY) break;

        const { number, issue } = pageNumberedIssues[idx];
        const sevColor = severityAccentColor(issue.severity);
        const summaryLine = `#${number} [${ISSUE_SEVERITY_LABELS[issue.severity]}] ${ISSUE_CATEGORY_LABELS[issue.category]}: ${issue.title}${issue.measuredValue ? `（実測: ${issue.measuredValue}）` : ''}`;
        drawSafeText(
          previewPage,
          font,
          truncateTextToWidth(font, summaryLine, 7.8, CONTENT_WIDTH),
          MARGIN,
          py,
          7.8,
          sevColor,
        );
        py -= 12.5;
        shownCount += 1;
      }

      const remainingCount = pageNumberedIssues.length - shownCount;
      if (remainingCount > 0 && py >= FOOTER_SAFE_Y + 4) {
        drawSafeText(
          previewPage,
          font,
          `…ほか ${remainingCount} 件（全件の詳細は次ページ以降の「指摘詳細一覧」を参照）`,
          MARGIN,
          py,
          7.4,
          rgb(0.45, 0.5, 0.58),
        );
      }
    }
  }

  // =========================================================
  // 3. 指摘詳細一覧ページ（全件・極長カード行分割対応）
  // =========================================================
  if (numberedIssues.length > 0) {
    let detailPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);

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

    const detailTopY = drawDetailHeader(detailPage, A4_HEIGHT - MARGIN);
    let dy = detailTopY;
    const maxSinglePageCardH = detailTopY - FOOTER_SAFE_Y - 4;

    for (const { number, issue } of numberedIssues) {
      const accent = severityAccentColor(issue.severity);
      const titleText = `#${number}  [${ISSUE_SEVERITY_LABELS[issue.severity]}]  P.${issue.pageNumber}  ${ISSUE_CATEGORY_LABELS[issue.category]} — ${issue.title}`;
      const metaParts = [
        issue.measuredValue ? `実測値: ${issue.measuredValue}` : null,
        issue.thresholdValue ? `基準値: ${issue.thresholdValue}` : null,
        issue.bboxPt ? `座標: ${formatBboxMm(issue.bboxPt)}` : null,
      ].filter(Boolean);
      const metaLine = metaParts.join('  /  ');

      const allLines: DetailLineItem[] = [
        ...wrapText(font, titleText, 8.8, CONTENT_WIDTH - 16).map((t) => ({
          text: t,
          size: 8.8,
          lineStep: 12,
          color: accent,
        })),
        ...(metaLine
          ? wrapText(font, metaLine, 7.6, CONTENT_WIDTH - 16).map((t) => ({
              text: t,
              size: 7.6,
              lineStep: 10.5,
              color: rgb(0.36, 0.42, 0.5),
            }))
          : []),
        ...wrapText(font, `原因・詳細: ${issue.detail}`, 7.8, CONTENT_WIDTH - 16).map((t) => ({
          text: t,
          size: 7.8,
          lineStep: 11,
          color: rgb(0.14, 0.18, 0.25),
        })),
        ...wrapText(font, `修正ガイド: ${issue.recommendation}`, 7.8, CONTENT_WIDTH - 16).map(
          (t) => ({
            text: t,
            size: 7.8,
            lineStep: 11,
            color: rgb(0.08, 0.34, 0.58),
          }),
        ),
      ];

      const totalCardHeight = 16 + allLines.reduce((sum, l) => sum + l.lineStep, 0);

      // 1 ページに収まる通常のカードで、現在ページ残り高さに収まらない場合のみ改ページ
      if (totalCardHeight <= maxSinglePageCardH && dy - totalCardHeight < FOOTER_SAFE_Y) {
        detailPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
        dy = drawDetailHeader(detailPage, A4_HEIGHT - MARGIN);
      }

      // 極長カード（1 ページ超過含む）も行単位チャンクで綺麗に複数ページへ分割描画する
      let lineIdx = 0;
      while (lineIdx < allLines.length) {
        const availableH = dy - FOOTER_SAFE_Y;
        if (availableH < 36 && dy < detailTopY) {
          detailPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
          dy = drawDetailHeader(detailPage, A4_HEIGHT - MARGIN);
        }

        const chunk: DetailLineItem[] = [];
        let chunkBodyH = 0;
        const maxBodyH = Math.max(20, dy - FOOTER_SAFE_Y - 16);
        while (lineIdx < allLines.length) {
          const next = allLines[lineIdx];
          if (chunk.length > 0 && chunkBodyH + next.lineStep > maxBodyH) {
            break;
          }
          chunk.push(next);
          chunkBodyH += next.lineStep;
          lineIdx += 1;
        }

        const chunkCardH = 16 + chunkBodyH;
        detailPage.drawRectangle({
          x: MARGIN,
          y: dy - chunkCardH,
          width: CONTENT_WIDTH,
          height: chunkCardH,
          color: rgb(0.99, 0.99, 1),
          borderColor: rgb(0.84, 0.88, 0.92),
          borderWidth: 0.6,
        });
        detailPage.drawRectangle({
          x: MARGIN,
          y: dy - chunkCardH,
          width: 3.5,
          height: chunkCardH,
          color: accent,
        });

        let ty = dy - 13;
        for (const item of chunk) {
          drawSafeText(detailPage, font, item.text, MARGIN + 10, ty, item.size, item.color);
          ty -= item.lineStep;
        }

        dy -= chunkCardH + 8;
        if (lineIdx < allLines.length) {
          detailPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
          dy = drawDetailHeader(detailPage, A4_HEIGHT - MARGIN);
        }
      }
    }
  }

  // =========================================================
  // 4. 全ページ共通フッター（ページ番号と重ならない幅制限付き）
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
    const pageLabel = `${idx + 1} / ${totalPages}`;
    const labelW = safeTextWidth(font, pageLabel, 7.5);
    const footerMaxW = Math.max(80, CONTENT_WIDTH - labelW - 16);
    drawSafeText(
      p,
      font,
      truncateTextToWidth(font, `Kenpan 検版レポート — ${result.fileName}`, 7.5, footerMaxW),
      MARGIN,
      18,
      7.5,
      rgb(0.45, 0.5, 0.58),
    );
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

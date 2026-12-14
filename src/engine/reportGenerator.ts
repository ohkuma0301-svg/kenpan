import { PRINT_METHOD_LABELS } from './profiles';
import {
  BoxRectPt,
  CheckProfile,
  DocumentInspectionResult,
  IssueCategory,
  IssueSeverity,
  PlateClassificationSource,
  PlateRole,
} from './types';

export const REPORT_SCHEMA_VERSION = 1;
const MM_PER_PT = 25.4 / 72;

export const ISSUE_CATEGORY_LABELS: Record<IssueCategory, string> = {
  geometry: '寸法・塗り足し',
  font: 'フォント・文字',
  image: '画像解像度',
  color: 'カラー空間',
  plate: '版構成',
  overprint: '抜き型・白版・OP',
  hairline: '細線・アウトライン',
  tac: '総インキ量 (TAC)',
  halftone: '網点（飛び/潰れ）',
  barcode: 'バーコード',
};

export const ISSUE_SEVERITY_LABELS: Record<IssueSeverity, string> = {
  error: 'NG',
  warning: '警告',
  info: '情報',
};

export const PLATE_ROLE_LABELS: Record<PlateRole, string> = {
  process: 'プロセス (CMYK)',
  spot: '絵柄特色',
  white: '白版',
  varnish: 'ニス・加工版',
  dieline: '抜き型（印刷対象外）',
};

export const CLASSIFICATION_SOURCE_LABELS: Record<PlateClassificationSource, string> = {
  manual: '手動設定',
  'esko-xmp': 'Esko XMP',
  'keyword-rule': 'キーワード規則',
  'process-default': 'プロセス標準',
  'spot-default': '特色標準',
};

export function formatBboxMm(bboxPt?: BoxRectPt): string {
  if (!bboxPt) return '';
  const x = (bboxPt.x0 * MM_PER_PT).toFixed(1);
  const y = (bboxPt.y0 * MM_PER_PT).toFixed(1);
  const w = Math.max(0, (bboxPt.x1 - bboxPt.x0) * MM_PER_PT).toFixed(1);
  const h = Math.max(0, (bboxPt.y1 - bboxPt.y0) * MM_PER_PT).toFixed(1);
  return `x=${x}mm, y=${y}mm, w=${w}mm, h=${h}mm`;
}

/**
 * RFC 4180 準拠 CSV セルエスケープ。
 * Excel での CSV インジェクション（先頭 =, +, -, @）を防ぐため安全にクォートしつつ保護する。
 */
function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * UTF-8 BOM 付き CSV レポートを生成する（Excel 等で文字化けせず全指摘を行単位で開ける形式）。
 */
export function generateCsvReport(
  result: DocumentInspectionResult,
  profile: CheckProfile,
): string {
  const header = [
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
  ];

  const rows: string[] = [header.map(escapeCsvCell).join(',')];

  result.issues.forEach((issue, idx) => {
    const cells = [
      String(idx + 1),
      result.fileName,
      profile.name,
      String(issue.pageNumber),
      ISSUE_SEVERITY_LABELS[issue.severity],
      ISSUE_CATEGORY_LABELS[issue.category],
      issue.ruleId,
      issue.title,
      issue.measuredValue ?? '',
      issue.thresholdValue ?? '',
      formatBboxMm(issue.bboxPt),
      issue.detail,
      issue.recommendation,
    ];
    rows.push(cells.map(escapeCsvCell).join(','));
  });

  // UTF-8 BOM + CRLF で日本語 Excel 互換を確保
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

/**
 * データ連携・アーカイブ向けの構造化 JSON レポートを生成する。
 */
export function generateJsonReport(
  result: DocumentInspectionResult,
  profile: CheckProfile,
  generatedAt = new Date().toISOString(),
): string {
  const pages = result.pages.map((page) => {
    const pageIssues = result.issues
      .map((issue, idx) => ({ number: idx + 1, ...issue }))
      .filter((issue) => issue.pageNumber === page.pageNumber);
    return {
      pageNumber: page.pageNumber,
      hasTrimBox: page.hasTrimBox,
      hasBleedBox: page.hasBleedBox,
      mediaSizeMm: page.mediaSizeMm,
      trimSizeMm: page.trimSizeMm,
      bleedSizeMm: page.bleedSizeMm,
      bleedMarginsMm: page.bleedMarginsMm,
      errorCount: pageIssues.filter((i) => i.severity === 'error').length,
      warningCount: pageIssues.filter((i) => i.severity === 'warning').length,
      issues: pageIssues.map((i) => ({
        number: i.number,
        id: i.id,
        ruleId: i.ruleId,
        severity: i.severity,
        severityLabel: ISSUE_SEVERITY_LABELS[i.severity],
        category: i.category,
        categoryLabel: ISSUE_CATEGORY_LABELS[i.category],
        title: i.title,
        detail: i.detail,
        measuredValue: i.measuredValue ?? null,
        thresholdValue: i.thresholdValue ?? null,
        bboxPt: i.bboxPt ?? null,
        bboxMm: formatBboxMm(i.bboxPt) || null,
        recommendation: i.recommendation,
      })),
    };
  });

  const tacIssues = result.issues.filter((i) => i.category === 'tac');
  const halftoneIssues = result.issues.filter((i) => i.category === 'halftone');

  const payload = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt,
    metadata: {
      fileName: result.fileName,
      fileSizeBytes: result.fileSizeBytes,
      sourceFormat: result.sourceFormat,
      pdfVersion: result.pdfVersion,
      creator: result.creator,
      pageCount: result.pageCount,
    },
    profile: {
      id: profile.id,
      name: profile.name,
      printMethod: profile.printMethod,
      printMethodLabel: PRINT_METHOD_LABELS[profile.printMethod],
      rules: result.appliedRuleConfig,
    },
    summary: {
      status: result.summary.status,
      errorCount: result.summary.errorCount,
      warningCount: result.summary.warningCount,
      okCount: result.summary.okCount,
      printablePlateCount: result.summary.printablePlateCount,
      passedChecks: result.summary.passedChecks,
    },
    plates: result.plates.map((plate) => ({
      id: plate.id,
      name: plate.name,
      kind: plate.kind,
      role: plate.role,
      roleLabel: PLATE_ROLE_LABELS[plate.role],
      classificationSource: plate.classificationSource,
      classificationSourceLabel: CLASSIFICATION_SOURCE_LABELS[plate.classificationSource],
      eskoInkType: plate.eskoInkType ?? null,
      usedOnPages: plate.usedOnPages,
    })),
    pages,
    barcodes: result.barcodes,
    tacAndHalftoneSummary: {
      maxTacLimitPercent: result.appliedRuleConfig.maxTacPercent,
      minHighlightDotPercent: result.appliedRuleConfig.minHighlightDotPercent,
      maxShadowDotPercent: result.appliedRuleConfig.maxShadowDotPercent,
      tacIssueCount: tacIssues.length,
      highlightIssueCount: halftoneIssues.filter((i) => i.ruleId === 'highlight-dot-too-low')
        .length,
      gradientHardEdgeIssueCount: halftoneIssues.filter((i) => i.ruleId === 'gradient-hard-edge')
        .length,
      shadowIssueCount: halftoneIssues.filter((i) => i.ruleId === 'shadow-dot-too-high').length,
      issues: [...tacIssues, ...halftoneIssues].map((i) => ({
        pageNumber: i.pageNumber,
        ruleId: i.ruleId,
        severity: i.severity,
        title: i.title,
        measuredValue: i.measuredValue ?? null,
        thresholdValue: i.thresholdValue ?? null,
      })),
    },
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * ダウンロードファイル名用の安全なベース名を生成する（拡張子除去・禁止文字置換）。
 */
export function buildReportFileName(
  sourceFileName: string,
  ext: 'pdf' | 'csv' | 'json',
  date = new Date(),
): string {
  const base = sourceFileName
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 80);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `kenpan_report_${base || 'document'}_${stamp}.${ext}`;
}

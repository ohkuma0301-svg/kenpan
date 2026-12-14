export const MAX_FILE_SIZE_BYTES = 300 * 1024 * 1024; // 300MB
export const DEFAULT_RENDER_DPI = 150;
export const DEFAULT_MAX_TOTAL_PIXELS = 16_000_000; // 約 4000 x 4000px（WASM メモリ保護上限）

export type SourceFileFormat = 'pdf' | 'ai-pdf-compatible';

export type PreflightErrorCode =
  | 'FILE_EMPTY'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_GRS'
  | 'AI_WITHOUT_PDF_COMPATIBILITY'
  | 'UNSUPPORTED_FORMAT'
  | 'ENCRYPTED_PDF'
  | 'CORRUPTED_PDF'
  | 'INVALID_PAGE_INDEX'
  | 'NO_DOCUMENT_LOADED'
  | 'WORKER_ERROR';

export class PreflightError extends Error {
  readonly code: PreflightErrorCode;
  readonly recommendation: string;

  constructor(code: PreflightErrorCode, message: string, recommendation: string) {
    super(message);
    this.name = 'PreflightError';
    this.code = code;
    this.recommendation = recommendation;
  }
}

export type PlateRole = 'process' | 'spot' | 'white' | 'varnish' | 'dieline';

export type PlateClassificationSource =
  | 'manual'
  | 'esko-xmp'
  | 'keyword-rule'
  | 'process-default'
  | 'spot-default';

export interface PlateInfo {
  id: string;
  name: string;
  kind: 'process' | 'spot';
  role: PlateRole;
  classificationSource: PlateClassificationSource;
  /** プレビュー合成用の代表 RGB (0..255) */
  previewRgb: [number, number, number];
  eskoInkType?: string;
  layerNames: string[];
  usedOnPages: number[];
}

export type PlateRoleOverrides = Record<string, PlateRole>;

export interface PlateKeywordRules {
  white: string[];
  dieline: string[];
  varnish: string[];
}

export type PrintMethod = 'gravure' | 'flexo-film' | 'flexo-corrugated' | 'offset';

export type RuleSeveritySetting = 'error' | 'warning' | 'off';

export interface RuleSeverityMap {
  bleedMissing: RuleSeveritySetting;
  bleedInsufficient: RuleSeveritySetting;
  fontNotOutlined: RuleSeveritySetting;
  textTooSmall: RuleSeveritySetting;
  reverseTextTooSmall: RuleSeveritySetting;
  imageLowDpi: RuleSeveritySetting;
  rgbColorUsed: RuleSeveritySetting;
  labColorUsed: RuleSeveritySetting;
  plateCountExceeded: RuleSeveritySetting;
  dielineNotSpot: RuleSeveritySetting;
  dielineOverprintOff: RuleSeveritySetting;
  whiteKnockoutRisk: RuleSeveritySetting;
  blackOverprintOff: RuleSeveritySetting;
  richBlackSmallObject: RuleSeveritySetting;
  hairlineStroke: RuleSeveritySetting;
  tacExceeded: RuleSeveritySetting;
  highlightDotTooLow: RuleSeveritySetting;
  gradientHardEdge: RuleSeveritySetting;
  shadowDotTooHigh: RuleSeveritySetting;
  barcodeCheckDigit: RuleSeveritySetting;
  barcodeMultiPlate: RuleSeveritySetting;
  barcodeSize: RuleSeveritySetting;
  barcodeQuietZone: RuleSeveritySetting;
}

export const DEFAULT_RULE_SEVERITIES: RuleSeverityMap = {
  bleedMissing: 'warning',
  bleedInsufficient: 'error',
  fontNotOutlined: 'warning',
  textTooSmall: 'error',
  reverseTextTooSmall: 'error',
  imageLowDpi: 'error',
  rgbColorUsed: 'error',
  labColorUsed: 'error',
  plateCountExceeded: 'error',
  dielineNotSpot: 'error',
  dielineOverprintOff: 'error',
  whiteKnockoutRisk: 'warning',
  blackOverprintOff: 'warning',
  richBlackSmallObject: 'error',
  hairlineStroke: 'error',
  tacExceeded: 'error',
  highlightDotTooLow: 'warning',
  gradientHardEdge: 'warning',
  shadowDotTooHigh: 'warning',
  barcodeCheckDigit: 'error',
  barcodeMultiPlate: 'error',
  barcodeSize: 'warning',
  barcodeQuietZone: 'warning',
};

export interface PreflightRuleConfig {
  minBleedMm: number;
  minImageDpi: number;
  minTextPt: number;
  minReverseTextPt: number;
  minLineWidthMm: number;
  minReverseLineWidthMm: number;
  minHighlightDotPercent: number;
  maxShadowDotPercent: number;
  maxTacPercent: number;
  maxPlateCount: number;
  richBlackTextMaxPt: number;
  richBlackLineMaxMm: number;
  blackOverprintMaxPt: number;
  minJanMagnification: number;
  minQrSizeMm: number;
  severities: RuleSeverityMap;
  keywordRules: PlateKeywordRules;
}

export interface CheckProfile {
  id: string;
  name: string;
  description: string;
  printMethod: PrintMethod;
  isBuiltIn: boolean;
  updatedAt: string;
  rules: PreflightRuleConfig;
}

export interface ProfileImportResult {
  imported: CheckProfile[];
  renamed: Array<{ original: string; renamed: string }>;
}

export const DEFAULT_PLATE_KEYWORD_RULES: PlateKeywordRules = {
  white: ['white', '白', 'シロ', 'しろ', 'w版', '白版', 'opaque'],
  dieline: [
    'dieline',
    'die',
    'cut',
    'crease',
    'kiss',
    '抜き',
    '抜型',
    '罫',
    'トムソン',
    'cad',
    'technical',
    '打抜',
    '型線',
  ],
  varnish: ['varnish', 'lacquer', 'coating', 'coat', 'opニス', 'ニス', 'グロス', 'マット'],
};

export const DEFAULT_RULE_CONFIG: PreflightRuleConfig = {
  minBleedMm: 3.0,
  minImageDpi: 300,
  minTextPt: 5.5,
  minReverseTextPt: 6.5,
  minLineWidthMm: 0.15,
  minReverseLineWidthMm: 0.25,
  minHighlightDotPercent: 3,
  maxShadowDotPercent: 95,
  maxTacPercent: 300,
  maxPlateCount: 8,
  richBlackTextMaxPt: 10.0,
  richBlackLineMaxMm: 0.3,
  blackOverprintMaxPt: 14.0,
  minJanMagnification: 0.8,
  minQrSizeMm: 10.0,
  severities: DEFAULT_RULE_SEVERITIES,
  keywordRules: DEFAULT_PLATE_KEYWORD_RULES,
};

export type IssueSeverity = 'error' | 'warning' | 'info';

export type IssueCategory =
  | 'geometry'
  | 'font'
  | 'image'
  | 'color'
  | 'plate'
  | 'overprint'
  | 'hairline'
  | 'tac'
  | 'halftone'
  | 'barcode';

export type PreflightRuleId =
  | 'bleed-missing'
  | 'bleed-insufficient'
  | 'font-not-outlined'
  | 'text-too-small'
  | 'reverse-text-too-small'
  | 'image-low-dpi'
  | 'rgb-color-used'
  | 'lab-color-used'
  | 'plate-count-exceeded'
  | 'dieline-not-spot'
  | 'dieline-overprint-off'
  | 'white-knockout-risk'
  | 'black-overprint-off'
  | 'rich-black-small-object'
  | 'hairline-stroke'
  | 'reverse-hairline-stroke'
  | 'outlined-thin-path'
  | 'outlined-reverse-thin-path'
  | 'tac-exceeded'
  | 'highlight-dot-too-low'
  | 'gradient-hard-edge'
  | 'shadow-dot-too-high'
  | 'barcode-check-digit-invalid'
  | 'barcode-multi-plate'
  | 'barcode-size-too-small'
  | 'barcode-quiet-zone-insufficient';

export type BarcodeFormatType = 'EAN-13' | 'EAN-8' | 'ITF' | 'Code128' | 'QRCode';

export interface BarcodePlateUsage {
  plateId: string;
  plateName: string;
  percent: number;
}

export interface DetectedBarcode {
  id: string;
  pageNumber: number;
  format: BarcodeFormatType;
  text: string;
  bboxPt: BoxRectPt;
  widthMm: number;
  heightMm: number;
  /** JAN/EAN の標準寸法に対する概算倍率 */
  magnification?: number;
  /** チェックディジット検証結果（対象外フォーマットは null） */
  checkDigitValid: boolean | null;
  usedArtworkPlates: BarcodePlateUsage[];
  quietZoneLeftMm?: number;
  quietZoneRightMm?: number;
  quietZoneRequiredLeftMm?: number;
  quietZoneRequiredRightMm?: number;
}

export interface PreflightIssue {
  id: string;
  ruleId: PreflightRuleId;
  pageNumber: number;
  severity: IssueSeverity;
  category: IssueCategory;
  title: string;
  detail: string;
  measuredValue?: string;
  thresholdValue?: string;
  /** フォントサイズ関連の指摘における実測 pt 値（pt / Q 切替表示用） */
  fontSizePt?: number;
  /** フォントサイズ関連の指摘における基準 pt 値（pt / Q 切替表示用） */
  thresholdPt?: number;
  recommendation: string;
  /** 検出バーコードへの参照 ID（バーコード指摘カードで詳細を展開表示する用） */
  barcodeId?: string;
  /** MediaBox 原点基準のレンダリング座標系（pt, 左上原点） */
  bboxPt?: BoxRectPt;
}

export interface PassedCheckItem {
  category: IssueCategory;
  title: string;
  detail: string;
}

export interface InspectionSummary {
  errorCount: number;
  warningCount: number;
  okCount: number;
  printablePlateCount: number;
  status: 'ng' | 'warning' | 'ok';
  passedChecks: PassedCheckItem[];
}

export interface InspectionInput {
  fileName: string;
  bytes: Uint8Array;
  /** ブラウザの File.size など、読み込み前に既知のバイトサイズ（省略時は bytes.byteLength） */
  declaredSizeBytes?: number;
  ruleConfig?: Partial<PreflightRuleConfig>;
  plateRoleOverrides?: PlateRoleOverrides;
}

export interface SizeMm {
  width: number;
  height: number;
}

export interface BoxRectPt {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface BleedMarginsMm {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PageGeometry {
  pageNumber: number;
  hasTrimBox: boolean;
  hasBleedBox: boolean;
  /** MediaBox 原点 (0, 0) 相対のレンダリング座標系（pt, 左上原点） */
  mediaBoxPt: BoxRectPt;
  trimBoxPt: BoxRectPt;
  bleedBoxPt: BoxRectPt;
  mediaSizeMm: SizeMm;
  trimSizeMm: SizeMm;
  bleedSizeMm: SizeMm;
  bleedMarginsMm: BleedMarginsMm;
}

export interface DocumentInspectionResult {
  fileName: string;
  fileSizeBytes: number;
  sourceFormat: SourceFileFormat;
  pdfVersion: string | null;
  creator: string | null;
  /** 検査完了日時（ISO 8601） */
  inspectedAt: string;
  pageCount: number;
  pages: PageGeometry[];
  plates: PlateInfo[];
  barcodes: DetectedBarcode[];
  issues: PreflightIssue[];
  summary: InspectionSummary;
  appliedRuleConfig: PreflightRuleConfig;
}

export interface PageThumbnail {
  pageIndex: number;
  pageNumber: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface InspectionHistoryEntry {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  inspectedAt: string;
  profileId: string;
  profileName: string;
  pageCount: number;
  errorCount: number;
  warningCount: number;
  okCount: number;
  status: 'ng' | 'warning' | 'ok';
}

export interface RenderPageOptions {
  targetDpi?: number;
  maxTotalPixels?: number;
}

export interface RenderedPageImage {
  pageIndex: number;
  width: number;
  height: number;
  effectiveDpi: number;
  wasDownscaled: boolean;
  rgba: Uint8ClampedArray;
}

export interface SeparationChannel {
  plateId: string;
  name: string;
  /** 0 = 0%, 255 = 100% の分版網点濃度配列（長さ width * height） */
  data: Uint8Array;
}

export interface PageSeparationData {
  pageIndex: number;
  width: number;
  height: number;
  effectiveDpi: number;
  wasDownscaled: boolean;
  channels: SeparationChannel[];
}

export type WhiteDisplayMode = 'normal' | 'checker' | 'magenta' | 'cyan' | 'lime';

export type DisplayOverlayMode = 'normal' | 'tac-heatmap' | 'halftone-anomalies' | 'issues-only';

export type RenderResolutionDpi = 150 | 300;

export interface SeparationCompositeOptions {
  visiblePlateIds: ReadonlySet<string>;
  whiteDisplayMode: WhiteDisplayMode;
}

export interface EyedropperPlateValue {
  plateId: string;
  name: string;
  role: PlateRole;
  percent: number;
  previewRgb: [number, number, number];
}

export interface EyedropperSample {
  xPx: number;
  yPx: number;
  /** 絵柄版（process + spot）合算の総インキ量（%）。白版・ニス・抜き型は除外 */
  tacPercent: number;
  plates: EyedropperPlateValue[];
}

export interface InspectionProgress {
  stage: 'validating' | 'opening' | 'analyzing-pages' | 'rendering';
  message: string;
  percent: number;
}

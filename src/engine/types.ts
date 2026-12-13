export const MAX_FILE_SIZE_BYTES = 300 * 1024 * 1024; // 300MB
export const DEFAULT_RENDER_DPI = 150;
export const HIGH_RES_RENDER_DPI = 300;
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
  | 'INVALID_PAGE_INDEX';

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

export interface InspectionInput {
  fileName: string;
  bytes: Uint8Array;
  /** ブラウザの File.size など、読み込み前に既知のバイトサイズ（省略時は bytes.byteLength） */
  declaredSizeBytes?: number;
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
  producer: string | null;
  pageCount: number;
  pages: PageGeometry[];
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

export interface InspectionProgress {
  stage: 'validating' | 'opening' | 'analyzing-pages' | 'rendering';
  message: string;
  percent: number;
}

import {
  InspectionInput,
  MAX_FILE_SIZE_BYTES,
  PreflightError,
  SourceFileFormat,
} from './types';

const PDF_MAGIC = '%PDF-';
const HEADER_SCAN_LIMIT = 1024;

function getFileExtension(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot < 0) return '';
  return fileName.slice(lastDot).toLowerCase();
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const scanLen = Math.min(bytes.length, HEADER_SCAN_LIMIT);
  let ascii = '';
  for (let i = 0; i < scanLen; i += 1) {
    ascii += String.fromCharCode(bytes[i]);
  }
  return ascii.includes(PDF_MAGIC);
}

/**
 * ファイルサイズ（0 バイトおよび 300MB 上限）を検証する。
 * メインスレッド側での事前拒否とエンジン側での検証の両方から共有利用する。
 */
export function validateFileSize(fileSize: number, actualByteLength?: number): void {
  if (fileSize <= 0 || (actualByteLength !== undefined && actualByteLength === 0)) {
    throw new PreflightError(
      'FILE_EMPTY',
      'ファイルが空（0 バイト）のため読み込めません。',
      '正しく書き出された PDF または PDF 互換 .ai ファイルを選択してください。',
    );
  }

  if (fileSize > MAX_FILE_SIZE_BYTES) {
    const sizeMb = (fileSize / (1024 * 1024)).toFixed(1);
    throw new PreflightError(
      'FILE_TOO_LARGE',
      `ファイルサイズ（${sizeMb} MB）が上限の 300 MB を超えています。`,
      '300 MB 以下に分割・軽量化（不要なアートボード外オブジェクト削除やページ分割）してから再度投入してください。',
    );
  }
}

/**
 * アップロードされた入力のファイルサイズ・拡張子・マジックバイトを検証し、
 * 対応フォーマット種別を返す。非対応時は原因と対処法を持つ PreflightError を投げる。
 */
export function validateInspectionInput(input: InspectionInput): SourceFileFormat {
  const fileSize = input.declaredSizeBytes ?? input.bytes.byteLength;
  validateFileSize(fileSize, input.bytes.byteLength);

  const ext = getFileExtension(input.fileName);

  if (ext === '.grs') {
    throw new PreflightError(
      'UNSUPPORTED_GRS',
      'レガシー PackEdge 形式（GRS / .grs）は非公開バイナリのため直接解析できません。',
      'PackEdge から Normalized PDF（.pdf）または PDF+ 形式で書き出してから再度アップロードしてください。',
    );
  }

  if (ext === '.ai') {
    if (!hasPdfHeader(input.bytes)) {
      throw new PreflightError(
        'AI_WITHOUT_PDF_COMPATIBILITY',
        'この .ai ファイルには PDF 互換データが含まれていません。',
        'Adobe Illustrator でファイルを開き、保存オプションの「PDF 互換ファイルを作成」をオンにして再保存するか、PDF/X 形式で書き出してください。',
      );
    }
    return 'ai-pdf-compatible';
  }

  if (ext === '.pdf') {
    if (!hasPdfHeader(input.bytes)) {
      throw new PreflightError(
        'CORRUPTED_PDF',
        'PDF ヘッダー（%PDF-）が見つからないため、破損しているか PDF 以外のファイルです。',
        '元の制作ソフト（PackEdge / Illustrator 等）から PDF を再書き出ししてください。',
      );
    }
    return 'pdf';
  }

  if (hasPdfHeader(input.bytes)) {
    return 'pdf';
  }

  throw new PreflightError(
    'UNSUPPORTED_FORMAT',
    `対応していないファイル形式です（${ext || '拡張子なし'}）。`,
    'PackEdge の Normalized PDF / PDF+、または Illustrator の PDF / PDF 互換 .ai ファイルをアップロードしてください。',
  );
}

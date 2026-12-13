import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import mupdf from 'mupdf';

const PT_PER_MM = 72 / 25.4;

export function mmToPt(mm: number): number {
  return mm * PT_PER_MM;
}

export interface SyntheticPageSpec {
  mediaWidthMm: number;
  mediaHeightMm: number;
  cropBoxMm?: { x: number; y: number; width: number; height: number };
  trimBoxMm?: { x: number; y: number; width: number; height: number };
  bleedBoxMm?: { x: number; y: number; width: number; height: number };
}

/**
 * 寸法・ボックスを指定した正常な合成テスト PDF を生成する。
 */
export async function createSyntheticPdf(pages: SyntheticPageSpec[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();

  for (const spec of pages) {
    const page = doc.addPage([mmToPt(spec.mediaWidthMm), mmToPt(spec.mediaHeightMm)]);

    if (spec.cropBoxMm) {
      page.setCropBox(
        mmToPt(spec.cropBoxMm.x),
        mmToPt(spec.cropBoxMm.y),
        mmToPt(spec.cropBoxMm.width),
        mmToPt(spec.cropBoxMm.height),
      );
    }

    if (spec.trimBoxMm) {
      page.setTrimBox(
        mmToPt(spec.trimBoxMm.x),
        mmToPt(spec.trimBoxMm.y),
        mmToPt(spec.trimBoxMm.width),
        mmToPt(spec.trimBoxMm.height),
      );
    }

    if (spec.bleedBoxMm) {
      page.setBleedBox(
        mmToPt(spec.bleedBoxMm.x),
        mmToPt(spec.bleedBoxMm.y),
        mmToPt(spec.bleedBoxMm.width),
        mmToPt(spec.bleedBoxMm.height),
      );
    }

    // プレビュー描画確認用の矩形（シアン系）
    page.drawRectangle({
      x: mmToPt(10),
      y: mmToPt(10),
      width: mmToPt(Math.max(10, spec.mediaWidthMm - 20)),
      height: mmToPt(Math.max(10, spec.mediaHeightMm - 20)),
      color: rgb(0.15, 0.55, 0.85),
    });
  }

  return doc.save();
}

/**
 * パスワード保護（暗号化）された合成テスト PDF を生成する。
 */
export async function createEncryptedPdf(): Promise<Uint8Array> {
  const plainBytes = await createSyntheticPdf([{ mediaWidthMm: 100, mediaHeightMm: 100 }]);
  const pdfDoc = new mupdf.PDFDocument(plainBytes);
  try {
    const buffer = pdfDoc.saveToBuffer('encrypt=aes-256,user-password=secret,owner-password=owner');
    try {
      return new Uint8Array(buffer.asUint8Array());
    } finally {
      buffer.destroy();
    }
  } finally {
    pdfDoc.destroy();
  }
}

/**
 * PDF 互換データを含まない PostScript ベースの .ai バイナリを模擬生成する。
 */
export function createNonPdfCompatibleAiBytes(): Uint8Array {
  const content = `%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator(R) 28.0\n%%Title: no-pdf-compat.ai\n%%EndComments\nshowpage\n%%EOF\n`;
  return new TextEncoder().encode(content);
}

/**
 * 現行 Illustrator で「PDF 互換ファイルを作成」オフ保存した際のプレースホルダー PDF 付き .ai を模擬生成する。
 */
export async function createIllustratorPlaceholderAiBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([mmToPt(210), mmToPt(297)]);
  page.drawText('This is an Adobe Illustrator File that was', {
    x: 40,
    y: 420,
    size: 12,
    font,
  });
  page.drawText('saved without PDF Content.', {
    x: 40,
    y: 400,
    size: 12,
    font,
  });
  return doc.save();
}

/**
 * レガシー PackEdge .grs バイナリを模擬生成する。
 */
export function createLegacyGrsBytes(): Uint8Array {
  return new Uint8Array([0x47, 0x52, 0x53, 0x00, 0x01, 0x02, 0x03, 0x04]);
}

/**
 * 破損した PDF バイト列を模擬生成する。
 */
export function createCorruptedPdfBytes(): Uint8Array {
  return new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Type /Broken');
}

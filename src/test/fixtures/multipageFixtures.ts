import mupdf from 'mupdf';
import { mmToPt } from './syntheticPdf';

/**
 * チケット 09 向け: 3 ページの異常混在 PDF
 * - P.1: 正常（十分な塗り足し 3mm、CMYK 太線のみ → OK）
 * - P.2: RGB 混在あり（エラー → NG）
 * - P.3: 塗り足しなし（BleedBox 未設定 → 警告）
 */
export function createMultipageMixedStatusPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const media = mmToPt(120);
    const res = doc.addObject({});

    // P.1: 正常ページ（OK）
    const p1 = doc.addPage(
      [0, 0, media, media],
      0,
      res,
      `q 0 0.5 0.5 0 k ${mmToPt(20).toFixed(2)} ${mmToPt(20).toFixed(2)} ${mmToPt(40).toFixed(2)} ${mmToPt(40).toFixed(2)} re f Q`,
    );
    p1.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(110), mmToPt(110)]);
    p1.put('BleedBox', [mmToPt(7), mmToPt(7), mmToPt(113), mmToPt(113)]);
    doc.insertPage(-1, p1);

    // P.2: RGB カラー混在（NG）
    const p2 = doc.addPage(
      [0, 0, media, media],
      0,
      res,
      `q 1 0 0 rg ${mmToPt(25).toFixed(2)} ${mmToPt(25).toFixed(2)} ${mmToPt(35).toFixed(2)} ${mmToPt(35).toFixed(2)} re f Q`,
    );
    p2.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(110), mmToPt(110)]);
    p2.put('BleedBox', [mmToPt(7), mmToPt(7), mmToPt(113), mmToPt(113)]);
    doc.insertPage(-1, p2);

    // P.3: BleedBox 未設定（警告）
    const p3 = doc.addPage(
      [0, 0, media, media],
      0,
      res,
      `q 0 0 0 0.5 k ${mmToPt(25).toFixed(2)} ${mmToPt(25).toFixed(2)} ${mmToPt(35).toFixed(2)} ${mmToPt(35).toFixed(2)} re f Q`,
    );
    p3.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(110), mmToPt(110)]);
    doc.insertPage(-1, p3);

    const buf = doc.saveToBuffer('');
    try {
      return new Uint8Array(buf.asUint8Array());
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
}

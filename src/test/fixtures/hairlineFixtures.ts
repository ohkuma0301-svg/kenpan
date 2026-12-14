import mupdf from 'mupdf';
import { mmToPt } from './syntheticPdf';

/**
 * チケット 06 向け:
 * - 0pt ストローク（デバイス依存ヘアライン）
 * - 0.10mm の正線ストローク（グラビア 0.15mm 未満、オフセット 0.08mm 以上）
 * - 0.18mm の白抜きストローク（グラビア白抜き 0.25mm 未満）
 * - アウトライン化済み文字を模擬した極細の塗りつぶしパス（幅 0.10mm × 長さ 8mm の塗り細線）
 * - 濃い背景上の極細白抜き塗りパス（幅 0.12mm × 長さ 8mm の白塗り細線）
 * - 正常な太線（0.5mm）および太い図形（20×20mm）
 * - 検査エリア外のトンボ 0.05mm 線および抜き型（Dieline）0.05mm 線（除外対象）
 */
export function createHairlineAndOutlinedTextPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(140);
    const trimMin = mmToPt(20);
    const trimMax = mmToPt(120);
    const bleedMin = mmToPt(17);
    const bleedMax = mmToPt(123);

    const csDie = doc.addObject([
      'Separation',
      'Dieline',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 0, 0], N: 1 },
    ]);
    const gsOpOn = doc.addObject({ Type: 'ExtGState', OP: true, op: true, OPM: 1 });
    const res = doc.addObject({
      ColorSpace: { CSD: csDie },
      ExtGState: { GSOn: gsOpOn },
    });

    const content = [
      // 1. 0pt ヘアライン（検査エリア内）
      `q 0 0 0 1 K 0 w ${mmToPt(30).toFixed(2)} ${mmToPt(30).toFixed(2)} m ${mmToPt(60).toFixed(2)} ${mmToPt(30).toFixed(2)} l S Q`,
      // 2. 0.10mm 正線ストローク
      `q 1 0 0 0 K ${mmToPt(0.1).toFixed(3)} w ${mmToPt(30).toFixed(2)} ${mmToPt(40).toFixed(2)} m ${mmToPt(60).toFixed(2)} ${mmToPt(40).toFixed(2)} l S Q`,
      // 3. 濃い背景 + 0.18mm 白抜きストローク
      `q 0 0 0 1 k ${mmToPt(28).toFixed(2)} ${mmToPt(46).toFixed(2)} ${mmToPt(36).toFixed(2)} ${mmToPt(10).toFixed(2)} re f Q`,
      `q 0 0 0 0 K ${mmToPt(0.18).toFixed(3)} w ${mmToPt(30).toFixed(2)} ${mmToPt(51).toFixed(2)} m ${mmToPt(60).toFixed(2)} ${mmToPt(51).toFixed(2)} l S Q`,
      // 4. アウトライン化済み文字の極細塗りパス（幅 0.10mm × 長さ 8mm）
      `q 0 0 0 1 k ${mmToPt(30).toFixed(2)} ${mmToPt(65).toFixed(2)} ${mmToPt(8).toFixed(2)} ${mmToPt(0.1).toFixed(3)} re f Q`,
      // 5. 濃い背景 + 極細白抜き塗りパス（幅 0.12mm × 長さ 8mm）
      `q 0 1 0 0 k ${mmToPt(28).toFixed(2)} ${mmToPt(74).toFixed(2)} ${mmToPt(16).toFixed(2)} ${mmToPt(8).toFixed(2)} re f Q`,
      `q 0 0 0 0 k ${mmToPt(30).toFixed(2)} ${mmToPt(78).toFixed(2)} ${mmToPt(8).toFixed(2)} ${mmToPt(0.12).toFixed(3)} re f Q`,
      // 6. 正常太線（0.5mm）＆太い図形（20×20mm）
      `q 1 0 0 0 K ${mmToPt(0.5).toFixed(3)} w ${mmToPt(75).toFixed(2)} ${mmToPt(30).toFixed(2)} m ${mmToPt(105).toFixed(2)} ${mmToPt(30).toFixed(2)} l S Q`,
      `q 0.3 0.2 0 0 k ${mmToPt(75).toFixed(2)} ${mmToPt(45).toFixed(2)} ${mmToPt(20).toFixed(2)} ${mmToPt(20).toFixed(2)} re f Q`,
      // 7. 検査エリア外のトンボ 0.05mm 線（除外されるべき）
      `q 0 0 0 1 K ${mmToPt(0.05).toFixed(3)} w ${mmToPt(4).toFixed(2)} ${mmToPt(4).toFixed(2)} m ${mmToPt(12).toFixed(2)} ${mmToPt(4).toFixed(2)} l S Q`,
      // 8. 抜き型 0.05mm 線（OP ON、除外されるべき）
      `q /GSOn gs /CSD CS 1.0 SCN ${mmToPt(0.05).toFixed(3)} w ${mmToPt(22).toFixed(2)} ${mmToPt(22).toFixed(2)} ${mmToPt(96).toFixed(2)} ${mmToPt(96).toFixed(2)} re S Q`,
    ].join('\n');

    const pageObj = doc.addPage([0, 0, mediaSize, mediaSize], 0, res, content);
    pageObj.put('TrimBox', [trimMin, trimMin, trimMax, trimMax]);
    pageObj.put('BleedBox', [bleedMin, bleedMin, bleedMax, bleedMax]);
    doc.insertPage(-1, pageObj);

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

/**
 * チケット 06 向け: 正常な太線（0.5mm）と太い図形のみを含むクリーン PDF。
 */
export function createCleanThickLinesPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(120);
    const res = doc.addObject({});
    const content = [
      `q 1 0 0 0 K ${mmToPt(0.6).toFixed(3)} w ${mmToPt(20).toFixed(2)} ${mmToPt(20).toFixed(2)} m ${mmToPt(90).toFixed(2)} ${mmToPt(20).toFixed(2)} l S Q`,
      `q 0 0.5 0.5 0 k ${mmToPt(20).toFixed(2)} ${mmToPt(40).toFixed(2)} ${mmToPt(30).toFixed(2)} ${mmToPt(30).toFixed(2)} re f Q`,
    ].join('\n');

    const pageObj = doc.addPage([0, 0, mediaSize, mediaSize], 0, res, content);
    pageObj.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(110), mmToPt(110)]);
    pageObj.put('BleedBox', [mmToPt(7), mmToPt(7), mmToPt(113), mmToPt(113)]);
    doc.insertPage(-1, pageObj);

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

/**
 * チケット 06 向け:
 * - スケール変換行列 cm（0.5 倍縮小）がかかった 0.20mm 線 → 実寸 0.10mm
 * - 中抜き複合パス（アウトライン化済み「口」文字: 外枠 1.5mm × 1.5mm、内穴 1.3mm × 1.3mm → 画線幅 0.10mm）
 */
export function createScaledAndCompoundGlyphPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(120);
    const res = doc.addObject({});

    const outerX = mmToPt(50);
    const outerY = mmToPt(50);
    const outerS = mmToPt(1.5);
    const innerX = mmToPt(50.1);
    const innerY = mmToPt(50.1);
    const innerS = mmToPt(1.3);

    const content = [
      // 1. 0.5倍スケール CTM 上の 0.20mm 線（実寸 0.10mm）、位置 x=20..40mm, y=30mm
      `q 0.5 0 0 0.5 ${mmToPt(20).toFixed(2)} ${mmToPt(30).toFixed(2)} cm 0 0 0 1 K ${mmToPt(0.2).toFixed(3)} w 0 0 m ${mmToPt(40).toFixed(2)} 0 l S Q`,
      // 2. 中抜き複合パス（「口」文字、even-odd 塗り f*）: 外枠 1.5mm、内穴 1.3mm → 画線幅 0.10mm
      `q 0 0 0 1 k ${outerX.toFixed(3)} ${outerY.toFixed(3)} ${outerS.toFixed(3)} ${outerS.toFixed(3)} re ${innerX.toFixed(3)} ${innerY.toFixed(3)} ${innerS.toFixed(3)} ${innerS.toFixed(3)} re f* Q`,
    ].join('\n');

    const pageObj = doc.addPage([0, 0, mediaSize, mediaSize], 0, res, content);
    pageObj.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(110), mmToPt(110)]);
    pageObj.put('BleedBox', [mmToPt(7), mmToPt(7), mmToPt(113), mmToPt(113)]);
    doc.insertPage(-1, pageObj);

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

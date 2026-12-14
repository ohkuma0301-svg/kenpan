import mupdf from 'mupdf';
import { mmToPt } from './syntheticPdf';

/**
 * チケット 05 向け:
 * - TrimBox (100x100mm) + BleedBox (106x106mm) の外側（トンボ・メモ領域）に RGB / 4pt 未アウトライン文字 / 10dpi 画像を配置
 * - 検査エリア内はクリーンな CMYK 矩形のみ
 */
export function createOutsideTrimOnlyIssuesPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(160);
    const trimMin = mmToPt(30);
    const trimMax = mmToPt(130);
    const bleedMin = mmToPt(27);
    const bleedMax = mmToPt(133);

    const imgPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceCMYK, [0, 0, 10, 10], false);
    imgPm.clear(100);
    const img = new mupdf.Image(imgPm);
    const imgObj = doc.addImage(img);
    imgPm.destroy();
    img.destroy();

    const fontObj = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
    const res = doc.addObject({
      Font: { F1: fontObj },
      XObject: { Im1: imgObj },
    });

    const outImgSize = mmToPt(15);
    const content = [
      // 検査エリア外（左下 4..19mm）に RGB 矩形・4pt 文字・低解像度画像を配置
      '1 0 0 rg 12 12 30 15 re f',
      'BT /F1 4 Tf 0 0 0 1 k 12 35 Td (Slug Note 4pt) Tj ET',
      `q ${outImgSize.toFixed(2)} 0 0 ${outImgSize.toFixed(2)} 12 45 cm /Im1 Do Q`,
      // 検査エリア内（中央 50..110mm）は正常 CMYK ベタのみ
      `0.4 0.2 0 0 k ${mmToPt(50).toFixed(2)} ${mmToPt(50).toFixed(2)} ${mmToPt(60).toFixed(2)} ${mmToPt(60).toFixed(2)} re f`,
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
 * チケット 05 向け:
 * - 抜き型（Dieline）のオーバープリント漏れ
 * - 白版（White）のノックアウト設定不備（OP OFF）
 * - スミ 100% 文字のオーバープリント漏れ
 * - 極小文字（8pt）＆細線（0.2mm）のリッチブラック（4色掛け合わせ）
 */
export function createOverprintIssuesPdf(options: { fixOverprint?: boolean } = {}): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(120);
    const trimMin = mmToPt(10);
    const trimMax = mmToPt(110);
    const bleedMin = mmToPt(7);
    const bleedMax = mmToPt(113);

    const csWhite = doc.addObject([
      'Separation',
      'White',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0.1, 0, 0, 0], N: 1 },
    ]);
    const csDieline = doc.addObject([
      'Separation',
      'Dieline',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 0, 0], N: 1 },
    ]);
    const gsOpOn = doc.addObject({ Type: 'ExtGState', OP: true, op: true, OPM: 1 });
    const gsOpOff = doc.addObject({ Type: 'ExtGState', OP: false, op: false, OPM: 0 });
    const fontObj = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });

    const res = doc.addObject({
      Font: { F1: fontObj },
      ColorSpace: { CSW: csWhite, CSD: csDieline },
      ExtGState: { GSOn: gsOpOn, GSOff: gsOpOff },
    });

    const gsRef = options.fixOverprint ? '/GSOn gs' : '/GSOff gs';
    const thinLinePt = mmToPt(0.2);

    const content = [
      // 絵柄ベース
      '0.5 0.1 0 0 k 40 40 240 240 re f',
      // 白版（OP ON なら OK、OFF なら white-knockout-risk）
      `q ${gsRef} /CSW cs 1.0 scn 50 50 200 200 re f Q`,
      // 抜き型（OP ON なら OK、OFF なら dieline-overprint-off）
      `q ${gsRef} /CSD CS 1.0 SCN 1 w 35 35 250 250 re S Q`,
      // スミ 100% 10pt 文字（OP ON なら OK、OFF なら black-overprint-off）
      `q ${gsRef} BT /F1 10 Tf 0 0 0 1 k 60 150 Td (Black 100 Text) Tj ET Q`,
      // リッチブラック極小文字 (8pt) & 細線 (0.2mm)
      ...(options.fixOverprint
        ? []
        : [
            'q BT /F1 8 Tf 0.6 0.5 0.5 1.0 k 60 180 Td (RichBlack 8pt) Tj ET Q',
            `q 0.6 0.5 0.5 1.0 K ${thinLinePt.toFixed(3)} w 60 210 m 160 210 l S Q`,
          ]),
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
 * チケット 05 向け: 通常特色名（CustomSpot_X）の線を持つ PDF（手動役割変更による再判定テスト用）。
 */
export function createCustomSpotLinePdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const size = mmToPt(100);
    const csCustom = doc.addObject([
      'Separation',
      'CustomSpot_X',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 0, 0], N: 1 },
    ]);
    const res = doc.addObject({ ColorSpace: { CS1: csCustom } });
    const content = '/CS1 CS 1.0 SCN 1 w 30 30 220 220 re S';

    const pageObj = doc.addPage([0, 0, size, size], 0, res, content);
    pageObj.put('TrimBox', [mmToPt(5), mmToPt(5), mmToPt(95), mmToPt(95)]);
    pageObj.put('BleedBox', [mmToPt(2), mmToPt(2), mmToPt(98), mmToPt(98)]);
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

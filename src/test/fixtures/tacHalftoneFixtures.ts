import mupdf from 'mupdf';
import { mmToPt } from './syntheticPdf';

/**
 * チケット 07 向け:
 * - TAC 超過領域（C90 M90 Y90 K80 = 350%）
 * - ハイライト極小網点領域（Cyan = 2%）
 * - グラデーション 0% 落ち領域（Magenta が 24% -> 3% へ段階低下し 0% へ急落）
 * - シャドウ潰れ領域（Black = 97%）
 */
export function createTacAndHalftoneIssuesPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(120);
    const res = doc.addObject({});

    const lines: string[] = [
      // 1. TAC 超過領域 (350%): 左上 (20..45mm, 20..45mm)
      `q 0.90 0.90 0.90 0.80 k ${mmToPt(20).toFixed(2)} ${mmToPt(20).toFixed(2)} ${mmToPt(25).toFixed(2)} ${mmToPt(25).toFixed(2)} re f Q`,
      // 2. ハイライト極小網点 (Cyan 2%): 右上 (60..85mm, 20..45mm)
      `q 0.02 0 0 0 k ${mmToPt(60).toFixed(2)} ${mmToPt(20).toFixed(2)} ${mmToPt(25).toFixed(2)} ${mmToPt(25).toFixed(2)} re f Q`,
      // 3. シャドウ潰れ (Black 97%): 左下 (20..45mm, 60..85mm)
      `q 0 0 0 0.97 k ${mmToPt(20).toFixed(2)} ${mmToPt(60).toFixed(2)} ${mmToPt(25).toFixed(2)} ${mmToPt(25).toFixed(2)} re f Q`,
    ];

    // 4. グラデーション 0% 落ち（Magenta 24% -> 4% まで 20 ステップで連続低下し、右端で 0% に急落）
    const steps = 20;
    const stepW = mmToPt(1.2);
    const baseX = mmToPt(60);
    const baseY = mmToPt(60);
    const gradH = mmToPt(25);
    for (let s = 0; s < steps; s += 1) {
      const m = 0.24 - (0.20 * s) / (steps - 1); // 0.24 -> 0.04
      lines.push(
        `q 0 ${m.toFixed(4)} 0 0 k ${(baseX + s * stepW).toFixed(2)} ${baseY.toFixed(2)} ${(stepW + 0.2).toFixed(2)} ${gradH.toFixed(2)} re f Q`,
      );
    }

    const pageObj = doc.addPage([0, 0, mediaSize, mediaSize], 0, res, lines.join('\n'));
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
 * チケット 07 向け:
 * 白版 100% + 絵柄 240%（C60 M60 Y60 K60）の重なり正常 PDF。
 * 白版を含めると 340% だが、白版は TAC から除外されるため TAC 超過にならない。
 * また網点も 60% 単一のためハイライト飛び・0% 落ち・シャドウ潰れゼロ。
 */
export function createWhiteOverlapSafeTacPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(120);
    const csWhite = doc.addObject([
      'Separation',
      'White',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0.1, 0, 0, 0], N: 1 },
    ]);
    const gsOpOn = doc.addObject({ Type: 'ExtGState', OP: true, op: true, OPM: 1 });
    const res = doc.addObject({
      ColorSpace: { CSW: csWhite },
      ExtGState: { GSOn: gsOpOn },
    });

    const content = [
      `q /GSOn gs /CSW cs 1.0 scn ${mmToPt(20).toFixed(2)} ${mmToPt(20).toFixed(2)} ${mmToPt(80).toFixed(2)} ${mmToPt(80).toFixed(2)} re f Q`,
      `q 0.60 0.60 0.60 0.60 k ${mmToPt(25).toFixed(2)} ${mmToPt(25).toFixed(2)} ${mmToPt(70).toFixed(2)} ${mmToPt(70).toFixed(2)} re f Q`,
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
 * チケット 07 向け:
 * 絵柄特色（PANTONE 485 C）に 2% のハイライト極小網点を持つ PDF。
 * 特色版でもハイライト飛びが検出されることを検証する。
 */
export function createSpotHighlightDotPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaSize = mmToPt(120);
    const csSpot = doc.addObject([
      'Separation',
      'PANTONE 485 C',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0.95, 1.0, 0], N: 1 },
    ]);
    const res = doc.addObject({
      ColorSpace: { CSSpot: csSpot },
    });

    const content = [
      // PANTONE 485 C 2%（25..55mm, 25..55mm）
      `q /CSSpot cs 0.02 scn ${mmToPt(25).toFixed(2)} ${mmToPt(25).toFixed(2)} ${mmToPt(30).toFixed(2)} ${mmToPt(30).toFixed(2)} re f Q`,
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

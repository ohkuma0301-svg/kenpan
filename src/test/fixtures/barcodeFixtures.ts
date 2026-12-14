import mupdf from 'mupdf';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';
import { mmToPt } from './syntheticPdf';

let writerReadyPromise: Promise<void> | null = null;

async function ensureWriterWasm(): Promise<void> {
  if (writerReadyPromise) return writerReadyPromise;
  writerReadyPromise = (async () => {
    const fsMod = 'node:fs';
    const pathMod = 'node:path';
    const fs = (await import(/* @vite-ignore */ fsMod)) as {
      readFileSync: (filePath: string) => Uint8Array;
    };
    const path = (await import(/* @vite-ignore */ pathMod)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd =
      (globalThis as unknown as { process?: { cwd?: () => string } }).process?.cwd?.() ?? '.';
    const wasmPath = path.resolve(
      cwd,
      'node_modules/zxing-wasm/dist/writer/zxing_writer.wasm',
    );
    const wasmBinary = new Uint8Array(fs.readFileSync(wasmPath)).buffer;
    prepareZXingModule({
      overrides: { wasmBinary },
      fireImmediately: false,
    });
  })();
  return writerReadyPromise;
}

interface DrawBarcodeOptions {
  format: 'EAN13' | 'EAN8' | 'ITF' | 'Code128' | 'QRCode';
  text: string;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  colorOp: string;
}

/**
 * zxing-wasm/writer のモジュールグリッドから PDF ベクター矩形列（re f）を生成する。
 */
async function renderBarcodePdfOps(opts: DrawBarcodeOptions): Promise<string> {
  await ensureWriterWasm();
  const written = await writeBarcode(opts.text, {
    format: opts.format,
    scale: 1,
    addQuietZones: false,
    addHRT: false,
  });
  if (written.error || !written.symbol.width || !written.symbol.height) {
    throw new Error(`バーコードフィクスチャ生成エラー (${opts.format}): ${written.error}`);
  }

  const { data, width, height } = written.symbol;
  const x0Pt = mmToPt(opts.xMm);
  const y0Pt = mmToPt(opts.yMm);
  const totalWPt = mmToPt(opts.widthMm);
  const totalHPt = mmToPt(opts.heightMm);
  const cellW = totalWPt / width;
  const cellH = totalHPt / height;

  const ops: string[] = [`q ${opts.colorOp}`];

  // 1 次元バーコードは 1 行分をフル高さで描画、2 次元は行ごとに連続ランで描画
  if (opts.format !== 'QRCode') {
    const midRow = Math.floor(height / 2);
    let x = 0;
    while (x < width) {
      if (data[midRow * width + x] < 128) {
        const startX = x;
        while (x < width && data[midRow * width + x] < 128) x += 1;
        const rx = x0Pt + startX * cellW;
        const rw = (x - startX) * cellW;
        ops.push(`${rx.toFixed(3)} ${y0Pt.toFixed(3)} ${rw.toFixed(3)} ${totalHPt.toFixed(3)} re`);
      } else {
        x += 1;
      }
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      let x = 0;
      while (x < width) {
        if (data[y * width + x] < 128) {
          const startX = x;
          while (x < width && data[y * width + x] < 128) x += 1;
          const rx = x0Pt + startX * cellW;
          // PDF の y 座標は下から上なので反転
          const ry = y0Pt + (height - 1 - y) * cellH;
          const rw = (x - startX) * cellW;
          ops.push(
            `${rx.toFixed(3)} ${ry.toFixed(3)} ${rw.toFixed(3)} ${(cellH + 0.02).toFixed(3)} re`,
          );
        } else {
          x += 1;
        }
      }
    }
  }

  ops.push('f Q');
  return ops.join('\n');
}

/**
 * チケット 08 向け:
 * 正常単色（K100%）JAN-13（倍率 1.0 倍 = 31.35mm、十分なクワイエットゾーン付き）+
 * 白版 100% 全面下引き（白版は絵柄掛け合わせとして誤検知されないこと）+
 * 正常サイズ（15×15mm）スミ単色 QR コード。
 */
export async function createCleanBarcodesPdf(): Promise<Uint8Array> {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaW = mmToPt(140);
    const mediaH = mmToPt(120);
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

    const janOps = await renderBarcodePdfOps({
      format: 'EAN13',
      text: '4901234567894',
      xMm: 25,
      yMm: 65,
      widthMm: 31.35,
      heightMm: 20,
      colorOp: '0 0 0 1 k',
    });

    const qrOps = await renderBarcodePdfOps({
      format: 'QRCode',
      text: 'https://kenpan.example/ok',
      xMm: 90,
      yMm: 65,
      widthMm: 16,
      heightMm: 16,
      colorOp: '0 0 0 1 k',
    });

    const content = [
      // 白版 100% 全面下引き（オーバープリント ON）
      `q /GSOn gs /CSW cs 1.0 scn ${mmToPt(15).toFixed(2)} ${mmToPt(15).toFixed(2)} ${mmToPt(110).toFixed(2)} ${mmToPt(90).toFixed(2)} re f Q`,
      janOps,
      qrOps,
    ].join('\n');

    const pageObj = doc.addPage([0, 0, mediaW, mediaH], 0, res, content);
    pageObj.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(130), mmToPt(110)]);
    pageObj.put('BleedBox', [mmToPt(7), mmToPt(7), mmToPt(133), mmToPt(113)]);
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
 * チケット 08 向け異常盛り合わせ PDF:
 * 1. 4 色掛け合わせリッチブラック JAN-13（4901234567894、C70 M60 Y60 K90）
 * 2. 縮小サイズ（約 0.65 倍 = 20.4mm）単色 JAN-13（4901234567801）
 * 3. 左右クワイエットゾーン不足（バー直近 0.4mm に濃い青ベタが密着）JAN-13（4901234567818）
 * 4. 極小サイズ（7×7mm < 10mm 基準）QR コード
 * 5. チェックディジット不正 ITF-14（14901234567899: 正しくは末尾 1）
 */
export async function createBarcodeIssuesPdf(): Promise<Uint8Array> {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaW = mmToPt(180);
    const mediaH = mmToPt(180);
    const res = doc.addObject({});

    // 1. 4 色掛け合わせ JAN-13（左上）
    const multiPlateJan = await renderBarcodePdfOps({
      format: 'EAN13',
      text: '4901234567894',
      xMm: 25,
      yMm: 130,
      widthMm: 31.35,
      heightMm: 20,
      colorOp: '0.70 0.60 0.60 0.90 k',
    });

    // 2. 縮小サイズ（0.65 倍 = 20.4mm）JAN-13（右上）
    const smallJan = await renderBarcodePdfOps({
      format: 'EAN13',
      text: '4901234567801',
      xMm: 105,
      yMm: 130,
      widthMm: 20.4,
      heightMm: 14,
      colorOp: '0 0 0 1 k',
    });

    // 3. クワイエットゾーン不足 JAN-13（左中）: 左バーの 2.0mm 手前に濃い絵柄矩形を近接（規格左 11X = 3.6mm に対し不足）
    const tightQzJan = await renderBarcodePdfOps({
      format: 'EAN13',
      text: '4901234567818',
      xMm: 30,
      yMm: 78,
      widthMm: 31.35,
      heightMm: 20,
      colorOp: '0 0 0 1 k',
    });
    const tightQzObstacle = `q 1 0 0 0 k ${mmToPt(20.0).toFixed(2)} ${mmToPt(76).toFixed(2)} ${mmToPt(8).toFixed(2)} ${mmToPt(24).toFixed(2)} re f Q`;

    // 4. 極小サイズ QR コード（7×7mm、右中）
    const smallQr = await renderBarcodePdfOps({
      format: 'QRCode',
      text: 'https://kenpan.example/s',
      xMm: 115,
      yMm: 82,
      widthMm: 7.0,
      heightMm: 7.0,
      colorOp: '0 0 0 1 k',
    });

    // 5. チェックディジット不正 ITF-14（14 桁: 14901234567899、正しくは末尾 1）
    const badItf = await renderBarcodePdfOps({
      format: 'ITF',
      text: '14901234567899',
      xMm: 25,
      yMm: 25,
      widthMm: 50,
      heightMm: 18,
      colorOp: '0 0 0 1 k',
    });

    const content = [
      multiPlateJan,
      smallJan,
      tightQzObstacle,
      tightQzJan,
      smallQr,
      badItf,
    ].join('\n');

    const pageObj = doc.addPage([0, 0, mediaW, mediaH], 0, res, content);
    pageObj.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(170), mmToPt(170)]);
    pageObj.put('BleedBox', [mmToPt(7), mmToPt(7), mmToPt(173), mmToPt(173)]);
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
 * チケット 08 向け追加フィクスチャ:
 * 1. JAN/EAN-8（49123456、スミ単色・正常）
 * 2. Code128（KENPAN-128、スミ単色・正常）
 * 3. 明るい黄色系代替色の単一特色 1 版（PANTONE 109 C）JAN-13（4901234567894）— 1 版正常単色かつ 300 DPI で確実に検出されること
 * 4. 右側バー直近 0.3mm に幅 0.3mm の細線枠（罫線）が密着した Code128 — 細線飛び越しバグが再発しないこと
 */
export async function createMultiFormatAndSpotBarcodePdf(): Promise<Uint8Array> {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaW = mmToPt(180);
    const mediaH = mmToPt(160);
    const csSpotYellow = doc.addObject([
      'Separation',
      'PANTONE 109 C',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0.05, 1.0, 0], N: 1 },
    ]);
    const res = doc.addObject({
      ColorSpace: { CSSY: csSpotYellow },
    });

    const ean8Ops = await renderBarcodePdfOps({
      format: 'EAN8',
      text: '49123456',
      xMm: 25,
      yMm: 115,
      widthMm: 22.11,
      heightMm: 18,
      colorOp: '0 0 0 1 k',
    });

    const code128Ops = await renderBarcodePdfOps({
      format: 'Code128',
      text: 'KENPAN-128',
      xMm: 80,
      yMm: 115,
      widthMm: 45,
      heightMm: 16,
      colorOp: '0 0 0 1 k',
    });

    const spotYellowJanOps = await renderBarcodePdfOps({
      format: 'EAN13',
      text: '4901234567894',
      xMm: 25,
      yMm: 65,
      widthMm: 31.35,
      heightMm: 20,
      colorOp: '/CSSY cs 1.0 scn',
    });

    // 右端（x=116.35mm）の直近 1.5mm に幅 0.35mm の細い罫線枠が近接した JAN-13（規格右 7X = 2.31mm に対し不足）
    const thinBorderJan = await renderBarcodePdfOps({
      format: 'EAN13',
      text: '4901234567825',
      xMm: 85,
      yMm: 65,
      widthMm: 31.35,
      heightMm: 20,
      colorOp: '0 0 0 1 k',
    });
    const thinRightRule = `q 0 0 0 1 k ${mmToPt(117.85).toFixed(2)} ${mmToPt(63).toFixed(2)} ${mmToPt(0.35).toFixed(2)} ${mmToPt(24).toFixed(2)} re f Q`;

    const content = [ean8Ops, code128Ops, spotYellowJanOps, thinBorderJan, thinRightRule].join(
      '\n',
    );

    const pageObj = doc.addPage([0, 0, mediaW, mediaH], 0, res, content);
    pageObj.put('TrimBox', [mmToPt(10), mmToPt(10), mmToPt(170), mmToPt(150)]);
    pageObj.put('BleedBox', [mmToPt(7), mmToPt(7), mmToPt(173), mmToPt(153)]);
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

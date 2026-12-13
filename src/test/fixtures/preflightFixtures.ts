import mupdf from 'mupdf';
import { mmToPt } from './syntheticPdf';

/**
 * チケット 02 向け: 基本構造の異常パターンを網羅した合成テスト PDF を生成する。
 * - 塗り足し不足（TrimBox 100x100mm, BleedBox 102x102mm → 上下左右 1mm < 3mm）
 * - 未アウトライン文字（通常 4pt 極小文字 + 濃い背景上の 5pt 白抜き文字）
 * - 低解像度画像（20x20px 画像を 50x50mm に配置 → 実効約 10 dpi < 300 dpi）
 * - RGB 混在（DeviceRGB 矩形）および Lab 混在（Lab 矩形）
 * - CMYK 4 版 + 特色 5 版 = 合計 9 版（上限 8 版超過）
 */
export function createStructureIssuesPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaW = mmToPt(120);
    const mediaH = mmToPt(120);
    const trimX = mmToPt(10);
    const trimY = mmToPt(10);
    const trimW = mmToPt(100);
    const trimH = mmToPt(100);

    // 20x20px の単純な CMYK 画像を埋め込む（50mm 配置で ~10 dpi の低解像度になる）
    const imgPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceCMYK, [0, 0, 20, 20], false);
    imgPm.clear(128);
    const img = new mupdf.Image(imgPm);
    const imgObj = doc.addImage(img);
    imgPm.destroy();
    img.destroy();

    // 非埋め込みの標準 Type1 フォント辞書（Helvetica）
    const fontObj = doc.addObject({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Helvetica',
    });

    // Lab カラースペース
    const labCs = doc.addObject([
      'Lab',
      { WhitePoint: [0.9505, 1.0, 1.089], Range: [-100, 100, -100, 100] },
    ]);

    // 5 つの特色（CMYK 4 版と合わせて合計 9 版）
    const spotNames = [
      'PANTONE 485 C',
      'PANTONE 286 C',
      'PANTONE 355 C',
      'PANTONE 116 C',
      'DIC 156',
    ];
    const colorSpaceDict: Record<string, unknown> = { LabCS: labCs };
    spotNames.forEach((name, idx) => {
      colorSpaceDict[`S${idx + 1}`] = doc.addObject([
        'Separation',
        name,
        'DeviceCMYK',
        {
          FunctionType: 2,
          Domain: [0, 1],
          C0: [0, 0, 0, 0],
          C1: [idx % 2, (idx + 1) % 2, 0.3, 0],
          N: 1,
        },
      ]);
    });

    const res = doc.addObject({
      Font: { F1: fontObj },
      XObject: { Im1: imgObj },
      ColorSpace: colorSpaceDict,
    });

    const imgW = mmToPt(50);
    const imgH = mmToPt(50);

    const content = [
      // CMYK 4 色すべてを使用（C, M, Y, K）
      '0.8 0.4 0.2 0.9 k 40 40 60 30 re f',
      // RGB 混在矩形
      '0.9 0.1 0.1 rg 120 40 50 30 re f',
      // Lab 混在矩形
      '/LabCS cs 50 40 -20 scn 190 40 40 30 re f',
      // 5 特色を使用
      '/S1 cs 0.8 scn 40 90 20 20 re f',
      '/S2 cs 0.7 scn 70 90 20 20 re f',
      '/S3 cs 0.6 scn 100 90 20 20 re f',
      '/S4 cs 0.5 scn 130 90 20 20 re f',
      '/S5 cs 0.9 scn 160 90 20 20 re f',
      // 低解像度画像（20x20px を 50x50mm に配置）
      `q ${imgW.toFixed(2)} 0 0 ${imgH.toFixed(2)} 40 130 cm /Im1 Do Q`,
      // 未アウトライン通常極小文字（4pt）
      'BT /F1 4 Tf 0 0 0 1 k 40 290 Td (Tiny 4pt Text) Tj ET',
      // 濃い背景上の白抜き極小文字（5pt, CMYK 0 0 0 0）
      '0 0 0 1 k 40 305 120 18 re f',
      'BT /F1 5 Tf 0 0 0 0 k 45 310 Td (Reverse 5pt) Tj ET',
    ].join('\n');

    const pageObj = doc.addPage([0, 0, mediaW, mediaH], 0, res, content);
    // TrimBox 100x100mm, BleedBox 102x102mm（塗り足し 1mm 不足）
    pageObj.put('TrimBox', [trimX, trimY, trimX + trimW, trimY + trimH]);
    pageObj.put('BleedBox', [
      trimX - mmToPt(1),
      trimY - mmToPt(1),
      trimX + trimW + mmToPt(1),
      trimY + trimH + mmToPt(1),
    ]);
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
 * チケット 02 向け: 基本構造がすべて正常なクリーン CMYK PDF（塗り足し 3mm、高解像度 350dpi、アウトライン済み図形のみ、RGB なし、4 版）。
 */
export function createCleanCmykPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const mediaW = mmToPt(120);
    const mediaH = mmToPt(120);
    const trimX = mmToPt(10);
    const trimY = mmToPt(10);
    const trimW = mmToPt(100);
    const trimH = mmToPt(100);

    // 300x300px 画像を 20x20mm に配置 → 約 381 dpi >= 300 dpi
    const imgPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceCMYK, [0, 0, 300, 300], false);
    imgPm.clear(64);
    const img = new mupdf.Image(imgPm);
    const imgObj = doc.addImage(img);
    imgPm.destroy();
    img.destroy();

    const res = doc.addObject({ XObject: { Im1: imgObj } });
    const imgW = mmToPt(20);
    const imgH = mmToPt(20);

    const content = [
      '0.5 0.2 0 0 k 40 40 120 120 re f',
      `q ${imgW.toFixed(2)} 0 0 ${imgH.toFixed(2)} 180 60 cm /Im1 Do Q`,
    ].join('\n');

    const pageObj = doc.addPage([0, 0, mediaW, mediaH], 0, res, content);
    pageObj.put('TrimBox', [trimX, trimY, trimX + trimW, trimY + trimH]);
    pageObj.put('BleedBox', [
      trimX - mmToPt(3),
      trimY - mmToPt(3),
      trimX + trimW + mmToPt(3),
      trimY + trimH + mmToPt(3),
    ]);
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
 * チケット 03 向け: Esko XMP メタデータ（egInk:）と特色（PANTONE 485 C / White / Dieline / OP Varnish）を含む PackEdge 模倣 PDF。
 */
export function createPackEdgeXmpSpotPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const size = mmToPt(100);

    const csP485 = doc.addObject([
      'Separation',
      'PANTONE 485 C',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 1, 0], N: 1 },
    ]);
    const csWhite = doc.addObject([
      'Separation',
      'OpaqueWhite',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0.1, 0, 0, 0], N: 1 },
    ]);
    const csDie = doc.addObject([
      'Separation',
      'CAD_Cut',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 0, 0], N: 1 },
    ]);
    const csVarnish = doc.addObject([
      'Separation',
      'MatteLacquer',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0, 0.2, 0], N: 1 },
    ]);

    const res = doc.addObject({
      ColorSpace: {
        CS1: csP485,
        CSW: csWhite,
        CSD: csDie,
        CSV: csVarnish,
      },
    });

    // 左半分に CMYK (C=0.5, M=0.3)、中央に PANTONE 485 C (0.8)、全面に白版 (1.0)、外周に抜き型、右上にニス
    const content = [
      '/CSW cs 1.0 scn 10 10 260 260 re f',
      '0.5 0.3 0 0 k 20 20 100 200 re f',
      '/CS1 cs 0.8 scn 130 20 100 200 re f',
      '/CSV cs 1.0 scn 180 180 60 60 re f',
      '/CSD CS 1.0 SCN 1 w 15 15 250 250 re S',
    ].join('\n');

    const pageObj = doc.addPage([0, 0, size, size], 0, res, content);
    pageObj.put('TrimBox', [mmToPt(5), mmToPt(5), mmToPt(95), mmToPt(95)]);
    pageObj.put('BleedBox', [mmToPt(2), mmToPt(2), mmToPt(98), mmToPt(98)]);
    doc.insertPage(-1, pageObj);

    // Esko PackEdge 形式の XMP メタデータを Catalog /Metadata へ埋め込む
    const xmpXml = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
           xmlns:egInk="http://ns.esko-graphics.com/grinfo/1.0/">
    <rdf:Description rdf:about="">
      <egInk:inks>
        <rdf:Seq>
          <rdf:li rdf:parseType="Resource">
            <egInk:name>Cyan</egInk:name>
            <egInk:type>process</egInk:type>
          </rdf:li>
          <rdf:li rdf:parseType="Resource">
            <egInk:name>Magenta</egInk:name>
            <egInk:type>process</egInk:type>
          </rdf:li>
          <rdf:li rdf:parseType="Resource">
            <egInk:name>PANTONE 485 C</egInk:name>
            <egInk:type>pantone</egInk:type>
          </rdf:li>
          <rdf:li rdf:parseType="Resource">
            <egInk:name>OpaqueWhite</egInk:name>
            <egInk:type>opaque</egInk:type>
          </rdf:li>
          <rdf:li rdf:parseType="Resource">
            <egInk:name>CAD_Cut</egInk:name>
            <egInk:type>technical</egInk:type>
          </rdf:li>
          <rdf:li rdf:parseType="Resource">
            <egInk:name>MatteLacquer</egInk:name>
            <egInk:type>varnish</egInk:type>
          </rdf:li>
        </rdf:Seq>
      </egInk:inks>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

    const metaStream = doc.addStream(xmpXml, { Type: 'Metadata', Subtype: 'XML' });
    const root = doc.getTrailer().get('Root');
    root.put('Metadata', metaStream);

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
 * チケット 03 向け: Esko XMP なし（Illustrator 想定）で日本語・英語の特色名から特殊版を自動分類するテスト PDF。
 */
export function createIllustratorKeywordSpotPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const size = mmToPt(100);
    const csWhite = doc.addObject([
      'Separation',
      '白版_W',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0, 0, 0], N: 1 },
    ]);
    const csDie = doc.addObject([
      'Separation',
      '抜き型_Dieline',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 1, 0, 0], N: 1 },
    ]);
    const csVarnish = doc.addObject([
      'Separation',
      'OPニス',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0, 0.3, 0], N: 1 },
    ]);
    const csSpot = doc.addObject([
      'Separation',
      'DIC 120',
      'DeviceCMYK',
      { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0.9, 0.1, 0, 0], N: 1 },
    ]);

    const res = doc.addObject({
      ColorSpace: { CSW: csWhite, CSD: csDie, CSV: csVarnish, CSS: csSpot },
    });

    const content = [
      '/CSW cs 1.0 scn 10 10 260 260 re f',
      '/CSS cs 0.6 scn 40 40 120 120 re f',
      '/CSV cs 1.0 scn 180 40 60 60 re f',
      '/CSD CS 1.0 SCN 1 w 15 15 250 250 re S',
    ].join('\n');

    const pageObj = doc.addPage([0, 0, size, size], 0, res, content);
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

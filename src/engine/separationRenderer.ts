import mupdf, {
  BlendMode,
  Color,
  ColorSpace,
  Device,
  DrawDevice,
  Image as MuPdfImage,
  Matrix,
  PDFDocument,
  PDFPage,
  Path,
  Pixmap,
  Rect,
  StrokeState,
  Text,
} from 'mupdf';
import {
  PROCESS_PLATES,
  isProcessPlateName,
  isSpecialLayerPlateRole,
  parseSpotNamesFromColorSpaceName,
} from './plateClassifier';
import {
  computePageRenderScale,
  openValidatedPdfDocument,
  validatePageIndex,
} from './preflightEngine';
import {
  DEFAULT_MAX_TOTAL_PIXELS,
  DEFAULT_RENDER_DPI,
  PageSeparationData,
  PlateInfo,
  PlateRole,
  RenderPageOptions,
  SeparationChannel,
} from './types';

function resolveSpotTint(
  cs: ColorSpace | null,
  color: number[],
  targetSpotName: string,
): { matched: boolean; tint: number; spotNames: string[] } {
  if (!cs) return { matched: false, tint: 0, spotNames: [] };
  const spotNames = parseSpotNamesFromColorSpaceName(cs.getName());
  if (spotNames.length === 0) {
    return { matched: false, tint: 0, spotNames: [] };
  }
  if (spotNames.includes('All')) {
    return { matched: true, tint: color[0] ?? 1, spotNames };
  }
  const idx = spotNames.indexOf(targetSpotName);
  if (idx >= 0) {
    return { matched: true, tint: color[idx] ?? 1, spotNames };
  }
  return { matched: false, tint: 0, spotNames };
}

function isSpecialNonKnockoutSpot(
  spotNames: string[],
  roleByName: Map<string, PlateRole>,
): boolean {
  if (spotNames.length === 0) return false;
  return spotNames.every((name) => {
    const role = roleByName.get(name);
    return role !== undefined && isSpecialLayerPlateRole(role);
  });
}

/**
 * DrawDevice への共通クリッピング・マスク・グループ転送コールバックを生成する。
 */
function createPassThroughCallbacks(drawDev: DrawDevice) {
  return {
    clipPath(path: Path, evenOdd: boolean, ctm: Matrix) {
      drawDev.clipPath(path, evenOdd, ctm);
    },
    clipStrokePath(path: Path, stroke: StrokeState, ctm: Matrix) {
      drawDev.clipStrokePath(path, stroke, ctm);
    },
    clipText(text: Text, ctm: Matrix) {
      drawDev.clipText(text, ctm);
    },
    clipStrokeText(text: Text, stroke: StrokeState, ctm: Matrix) {
      drawDev.clipStrokeText(text, stroke, ctm);
    },
    clipImageMask(image: MuPdfImage, ctm: Matrix) {
      drawDev.clipImageMask(image, ctm);
    },
    popClip() {
      drawDev.popClip();
    },
    beginMask(bbox: Rect, luminosity: boolean, colorspace: ColorSpace, color: number[]) {
      drawDev.beginMask(bbox, luminosity, colorspace, color as Color);
    },
    endMask() {
      drawDev.endMask();
    },
    beginGroup(
      bbox: Rect,
      colorspace: ColorSpace,
      isolated: boolean,
      knockout: boolean,
      blendmode: BlendMode,
      alpha: number,
    ) {
      drawDev.beginGroup(bbox, colorspace, isolated, knockout, blendmode, alpha);
    },
    endGroup() {
      drawDev.endGroup();
    },
  };
}

/**
 * MediaBox 原点に揃えた描画変換行列を生成する（MediaBox ≠ CropBox でも 1px ズレなし）。
 */
function buildMediaOriginScaleMatrix(page: PDFPage, scale: number): Matrix {
  const mediaRect = page.getBounds('MediaBox');
  const cropRect = page.getBounds('CropBox');
  const dx = cropRect[0] - mediaRect[0];
  const dy = cropRect[1] - mediaRect[1];
  const scaleMat = mupdf.Matrix.scale(scale, scale);
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
    return scaleMat;
  }
  return mupdf.Matrix.concat(mupdf.Matrix.translate(dx, dy), scaleMat);
}

function renderProcessChannels(
  page: PDFPage,
  scaleMatrix: Matrix,
  width: number,
  height: number,
  hasSpotPlates: boolean,
  roleByName: Map<string, PlateRole>,
): Record<(typeof PROCESS_PLATES)[number], Uint8Array> {
  const pixelCount = width * height;
  const result = {
    Cyan: new Uint8Array(pixelCount),
    Magenta: new Uint8Array(pixelCount),
    Yellow: new Uint8Array(pixelCount),
    Black: new Uint8Array(pixelCount),
  };

  if (!hasSpotPlates) {
    const pm = page.toPixmap(
      mupdf.Matrix.scale(scaleMatrix[0], scaleMatrix[3]),
      mupdf.ColorSpace.DeviceCMYK,
      false,
      true,
      undefined,
      'MediaBox',
    );
    try {
      const pixels = pm.getPixels();
      const copyW = Math.min(width, pm.getWidth());
      const copyH = Math.min(height, pm.getHeight());
      const srcW = pm.getWidth();
      for (let y = 0; y < copyH; y += 1) {
        for (let x = 0; x < copyW; x += 1) {
          const s = (y * srcW + x) * 4;
          const d = y * width + x;
          result.Cyan[d] = pixels[s];
          result.Magenta[d] = pixels[s + 1];
          result.Yellow[d] = pixels[s + 2];
          result.Black[d] = pixels[s + 3];
        }
      }
    } finally {
      pm.destroy();
    }
    return result;
  }

  const cmykPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceCMYK, [0, 0, width, height], false);
  // MuPDF の Pixmap.clear(v) は輝度ベース（255=白紙, 0=全面黒）。CMYK 白紙 (0,0,0,0) は clear(255) で初期化する
  cmykPm.clear(255);
  const drawDev = new mupdf.DrawDevice(mupdf.Matrix.identity, cmykPm);

  const mapProcessColor = (
    cs: ColorSpace | null,
    color: number[],
  ): { skip: boolean; cs: ColorSpace; color: Color } => {
    if (!cs) return { skip: true, cs: mupdf.ColorSpace.DeviceCMYK, color: [0, 0, 0, 0] };
    const spotNames = parseSpotNamesFromColorSpaceName(cs.getName());
    if (spotNames.length > 0) {
      if (spotNames.includes('All')) {
        const t = color[0] ?? 1;
        return { skip: false, cs: mupdf.ColorSpace.DeviceCMYK, color: [t, t, t, t] };
      }
      if (isSpecialNonKnockoutSpot(spotNames, roleByName)) {
        return { skip: true, cs: mupdf.ColorSpace.DeviceCMYK, color: [0, 0, 0, 0] };
      }
      const cmyk: [number, number, number, number] = [0, 0, 0, 0];
      spotNames.forEach((name, i) => {
        const val = color[i] ?? 0;
        if (name === 'Cyan') cmyk[0] = val;
        else if (name === 'Magenta') cmyk[1] = val;
        else if (name === 'Yellow') cmyk[2] = val;
        else if (name === 'Black') cmyk[3] = val;
      });
      return { skip: false, cs: mupdf.ColorSpace.DeviceCMYK, color: cmyk };
    }
    return { skip: false, cs, color: color as Color };
  };

  const filterDev = new mupdf.Device({
    ...createPassThroughCallbacks(drawDev),
    fillPath(path, evenOdd, ctm, colorspace, color, alpha) {
      const mapped = mapProcessColor(colorspace, color);
      if (!mapped.skip) {
        drawDev.fillPath(path, evenOdd, ctm, mapped.cs, mapped.color, alpha);
      }
    },
    strokePath(path, stroke, ctm, colorspace, color, alpha) {
      const mapped = mapProcessColor(colorspace, color);
      if (!mapped.skip) {
        drawDev.strokePath(path, stroke, ctm, mapped.cs, mapped.color, alpha);
      }
    },
    fillText(text, ctm, colorspace, color, alpha) {
      const mapped = mapProcessColor(colorspace, color);
      if (!mapped.skip) {
        drawDev.fillText(text, ctm, mapped.cs, mapped.color, alpha);
      }
    },
    strokeText(text, stroke, ctm, colorspace, color, alpha) {
      const mapped = mapProcessColor(colorspace, color);
      if (!mapped.skip) {
        drawDev.strokeText(text, stroke, ctm, mapped.cs, mapped.color, alpha);
      }
    },
    fillShade(shade, ctm, alpha) {
      drawDev.fillShade(shade, ctm, alpha);
    },
    fillImage(image, ctm, alpha) {
      drawDev.fillImage(image, ctm, alpha);
    },
    fillImageMask(image, ctm, colorspace, color, alpha) {
      const mapped = mapProcessColor(colorspace, color);
      if (!mapped.skip) {
        drawDev.fillImageMask(image, ctm, mapped.cs, mapped.color, alpha);
      }
    },
  });

  try {
    page.run(filterDev, scaleMatrix);
    drawDev.close();
    const pixels = cmykPm.getPixels();
    for (let i = 0; i < pixelCount; i += 1) {
      const s = i * 4;
      result.Cyan[i] = pixels[s];
      result.Magenta[i] = pixels[s + 1];
      result.Yellow[i] = pixels[s + 2];
      result.Black[i] = pixels[s + 3];
    }
  } finally {
    filterDev.close();
    filterDev.destroy();
    drawDev.destroy();
    cmykPm.destroy();
  }

  return result;
}

function renderSingleSpotChannel(
  page: PDFPage,
  scaleMatrix: Matrix,
  width: number,
  height: number,
  targetPlate: PlateInfo,
  roleByName: Map<string, PlateRole>,
): Uint8Array {
  const pixelCount = width * height;
  const channel = new Uint8Array(pixelCount);
  const isSpecialLayer = isSpecialLayerPlateRole(targetPlate.role);

  const grayPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, width, height], false);
  grayPm.clear(255);
  const drawDev = new mupdf.DrawDevice(mupdf.Matrix.identity, grayPm);

  const mapSpotGray = (
    cs: ColorSpace | null,
    color: number[],
  ): { skip: boolean; grayValue: number } => {
    const { matched, tint, spotNames } = resolveSpotTint(cs, color, targetPlate.name);
    if (matched) {
      return { skip: false, grayValue: Math.max(0, Math.min(1, 1 - tint)) };
    }
    if (isSpecialLayer || isSpecialNonKnockoutSpot(spotNames, roleByName)) {
      return { skip: true, grayValue: 1 };
    }
    return { skip: false, grayValue: 1 };
  };

  const filterDev = new mupdf.Device({
    ...createPassThroughCallbacks(drawDev),
    fillPath(path, evenOdd, ctm, colorspace, color, alpha) {
      const mapped = mapSpotGray(colorspace, color);
      if (!mapped.skip) {
        drawDev.fillPath(path, evenOdd, ctm, mupdf.ColorSpace.DeviceGray, [mapped.grayValue], alpha);
      }
    },
    strokePath(path, stroke, ctm, colorspace, color, alpha) {
      const mapped = mapSpotGray(colorspace, color);
      if (!mapped.skip) {
        drawDev.strokePath(
          path,
          stroke,
          ctm,
          mupdf.ColorSpace.DeviceGray,
          [mapped.grayValue],
          alpha,
        );
      }
    },
    fillText(text, ctm, colorspace, color, alpha) {
      const mapped = mapSpotGray(colorspace, color);
      if (!mapped.skip) {
        drawDev.fillText(text, ctm, mupdf.ColorSpace.DeviceGray, [mapped.grayValue], alpha);
      }
    },
    strokeText(text, stroke, ctm, colorspace, color, alpha) {
      const mapped = mapSpotGray(colorspace, color);
      if (!mapped.skip) {
        drawDev.strokeText(
          text,
          stroke,
          ctm,
          mupdf.ColorSpace.DeviceGray,
          [mapped.grayValue],
          alpha,
        );
      }
    },
    fillImage(_image, ctm, alpha) {
      if (isSpecialLayer) return;
      // 絵柄特色の上に配置された画像は特色をノックアウト（白=濃度0%）する
      const rectPath = new mupdf.Path();
      try {
        rectPath.rect(0, 0, 1, 1);
        drawDev.fillPath(rectPath, false, ctm, mupdf.ColorSpace.DeviceGray, [1], alpha);
      } finally {
        rectPath.destroy();
      }
    },
    fillImageMask(image, ctm, colorspace, color, alpha) {
      const mapped = mapSpotGray(colorspace, color);
      if (!mapped.skip) {
        drawDev.fillImageMask(image, ctm, mupdf.ColorSpace.DeviceGray, [mapped.grayValue], alpha);
      }
    },
  });

  try {
    page.run(filterDev, scaleMatrix);
    drawDev.close();
    const grayPixels = grayPm.getPixels();
    for (let i = 0; i < pixelCount; i += 1) {
      channel[i] = 255 - grayPixels[i];
    }
  } finally {
    filterDev.close();
    filterDev.destroy();
    drawDev.destroy();
    grayPm.destroy();
  }

  return channel;
}

/**
 * すでに開かれた PDFDocument から指定ページのマルチチャンネル分版データを生成する（PDF 再オープン回避用）。
 */
export function renderPageSeparationsFromDoc(
  pdfDoc: PDFDocument,
  pageIndex: number,
  plates: PlateInfo[],
  options: RenderPageOptions = {},
): PageSeparationData {
  const targetDpi = options.targetDpi ?? DEFAULT_RENDER_DPI;
  const maxTotalPixels = options.maxTotalPixels ?? DEFAULT_MAX_TOTAL_PIXELS;

  validatePageIndex(pageIndex, pdfDoc.countPages());

  const page = pdfDoc.loadPage(pageIndex);
  try {
    const { effectiveDpi, scale, wasDownscaled, width, height } = computePageRenderScale(
      page,
      targetDpi,
      maxTotalPixels,
    );
    const scaleMatrix = buildMediaOriginScaleMatrix(page, scale);

    const spotPlates = plates.filter((p) => p.kind === 'spot');
    const roleByName = new Map<string, PlateRole>(plates.map((p) => [p.name, p.role]));

    const processData = renderProcessChannels(
      page,
      scaleMatrix,
      width,
      height,
      spotPlates.length > 0,
      roleByName,
    );

    const channels: SeparationChannel[] = [];
    for (const plate of plates) {
      if (plate.kind === 'process' && isProcessPlateName(plate.name)) {
        channels.push({
          plateId: plate.id,
          name: plate.name,
          data: processData[plate.name],
        });
      } else {
        const spotChannel = renderSingleSpotChannel(
          page,
          scaleMatrix,
          width,
          height,
          plate,
          roleByName,
        );
        channels.push({
          plateId: plate.id,
          name: plate.name,
          data: spotChannel,
        });
      }
    }

    return {
      pageIndex,
      width,
      height,
      effectiveDpi,
      wasDownscaled,
      channels,
    };
  } finally {
    page.destroy();
  }
}

/**
 * 指定ページの CMYK＋全特色のマルチチャンネル分版データを生成する。
 */
export async function renderPageSeparations(
  bytes: Uint8Array,
  pageIndex: number,
  plates: PlateInfo[],
  options: RenderPageOptions = {},
): Promise<PageSeparationData> {
  const pdfDoc = openValidatedPdfDocument(bytes);
  try {
    return renderPageSeparationsFromDoc(pdfDoc, pageIndex, plates, options);
  } finally {
    pdfDoc.destroy();
  }
}

function safeCloseAndDestroy(obj: { close?: () => void; destroy?: () => void } | null): void {
  if (!obj) return;
  try {
    obj.close?.();
  } catch {
    // ignore close errors during cleanup
  }
  try {
    obj.destroy?.();
  } catch {
    // ignore destroy errors during cleanup
  }
}

/**
 * バーコード高精度検出用の軽量 1 パス絵柄グレースケール画像を生成する（白版・抜き型・ニス除外、既定 300 DPI）。
 * 絵柄特色は代替色の明度に左右されず tint 濃度（1 - tint）で黒側へ描画するため、黄色系などの単一特色バーコードも確実に検出できる。
 */
export function renderArtworkScanSurfaceFromPage(
  page: PDFPage,
  plates: PlateInfo[],
  targetDpi = 300,
  maxTotalPixels = DEFAULT_MAX_TOTAL_PIXELS,
): { width: number; height: number; effectiveDpi: number; rgba: Uint8ClampedArray } {
  const { effectiveDpi, scale, width, height } = computePageRenderScale(
    page,
    targetDpi,
    maxTotalPixels,
  );
  const scaleMatrix = buildMediaOriginScaleMatrix(page, scale);
  const roleByName = new Map<string, PlateRole>();
  for (const p of plates) {
    roleByName.set(p.name, p.role);
  }

  let grayPm: Pixmap | null = null;
  let drawDev: DrawDevice | null = null;
  let filterDev: Device | null = null;

  const mapArtworkColor = (
    cs: ColorSpace | null,
    color: number[],
  ): { skip: boolean; cs: ColorSpace; color: Color } => {
    if (!cs) {
      return { skip: false, cs: mupdf.ColorSpace.DeviceGray, color: [0] };
    }
    const spotNames = parseSpotNamesFromColorSpaceName(cs.getName());
    if (spotNames.length > 0) {
      if (isSpecialNonKnockoutSpot(spotNames, roleByName)) {
        return { skip: true, cs: mupdf.ColorSpace.DeviceGray, color: [1] };
      }
      // 絵柄特色は代替色の輝度（黄色等で薄くなる）を使わず、最大 tint 濃度を黒側へ写像する
      let maxTint = 0;
      for (let i = 0; i < spotNames.length; i += 1) {
        const role = roleByName.get(spotNames[i]);
        if (role !== undefined && isSpecialLayerPlateRole(role)) continue;
        const t = color[i] ?? 1;
        if (t > maxTint) maxTint = t;
      }
      const gray = Math.max(0, Math.min(1, 1 - maxTint));
      return { skip: false, cs: mupdf.ColorSpace.DeviceGray, color: [gray] };
    }
    return { skip: false, cs, color: color as Color };
  };

  try {
    grayPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, width, height], false);
    grayPm.clear(255);
    drawDev = new mupdf.DrawDevice(mupdf.Matrix.identity, grayPm);
    const activeDrawDev = drawDev;

    filterDev = new mupdf.Device({
      ...createPassThroughCallbacks(activeDrawDev),
      fillPath(path, evenOdd, ctm, colorspace, color, alpha) {
        const mapped = mapArtworkColor(colorspace, color);
        if (!mapped.skip) {
          activeDrawDev.fillPath(path, evenOdd, ctm, mapped.cs, mapped.color, alpha);
        }
      },
      strokePath(path, stroke, ctm, colorspace, color, alpha) {
        const mapped = mapArtworkColor(colorspace, color);
        if (!mapped.skip) {
          activeDrawDev.strokePath(path, stroke, ctm, mapped.cs, mapped.color, alpha);
        }
      },
      fillText(text, ctm, colorspace, color, alpha) {
        const mapped = mapArtworkColor(colorspace, color);
        if (!mapped.skip) {
          activeDrawDev.fillText(text, ctm, mapped.cs, mapped.color, alpha);
        }
      },
      strokeText(text, stroke, ctm, colorspace, color, alpha) {
        const mapped = mapArtworkColor(colorspace, color);
        if (!mapped.skip) {
          activeDrawDev.strokeText(text, stroke, ctm, mapped.cs, mapped.color, alpha);
        }
      },
      fillShade(shade, ctm, alpha) {
        activeDrawDev.fillShade(shade, ctm, alpha);
      },
      fillImage(image, ctm, alpha) {
        activeDrawDev.fillImage(image, ctm, alpha);
      },
      fillImageMask(image, ctm, colorspace, color, alpha) {
        const mapped = mapArtworkColor(colorspace, color);
        if (!mapped.skip) {
          activeDrawDev.fillImageMask(image, ctm, mapped.cs, mapped.color, alpha);
        }
      },
    });

    page.run(filterDev, scaleMatrix);
    activeDrawDev.close();
    const grayPixels = grayPm.getPixels();
    const pixelCount = width * height;
    const rgba = new Uint8ClampedArray(pixelCount * 4);
    for (let i = 0; i < pixelCount; i += 1) {
      const v = grayPixels[i];
      const dst = i * 4;
      rgba[dst] = v;
      rgba[dst + 1] = v;
      rgba[dst + 2] = v;
      rgba[dst + 3] = 255;
    }
    return { width, height, effectiveDpi, rgba };
  } finally {
    safeCloseAndDestroy(filterDev);
    safeCloseAndDestroy(drawDev);
    safeCloseAndDestroy(grayPm);
  }
}

export { compositeSeparations, sampleSeparationsAt } from './separationComposite';

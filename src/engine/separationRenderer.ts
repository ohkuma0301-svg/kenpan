import mupdf, { Color, ColorSpace, Matrix, PDFPage } from 'mupdf';
import {
  PROCESS_PLATES,
  isProcessPlateName,
  parseSpotNamesFromColorSpaceName,
} from './plateClassifier';
import { openValidatedPdfDocument } from './preflightEngine';
import {
  DEFAULT_MAX_TOTAL_PIXELS,
  DEFAULT_RENDER_DPI,
  PageSeparationData,
  PlateInfo,
  PlateRole,
  PreflightError,
  RenderPageOptions,
  SeparationChannel,
} from './types';

function computeRenderScale(
  page: PDFPage,
  targetDpi: number,
  maxTotalPixels: number,
): { effectiveDpi: number; scale: number; wasDownscaled: boolean; width: number; height: number } {
  const mediaRect = page.getBounds('MediaBox');
  const widthPt = Math.max(1, mediaRect[2] - mediaRect[0]);
  const heightPt = Math.max(1, mediaRect[3] - mediaRect[1]);

  const rawScale = targetDpi / 72;
  const estimatedPixels = widthPt * rawScale * (heightPt * rawScale);

  let effectiveDpi = targetDpi;
  let wasDownscaled = false;
  if (estimatedPixels > maxTotalPixels) {
    const factor = Math.sqrt(maxTotalPixels / estimatedPixels);
    effectiveDpi = Math.max(1, targetDpi * factor);
    wasDownscaled = true;
  }

  const scale = effectiveDpi / 72;
  const width = Math.max(1, Math.ceil(widthPt * scale));
  const height = Math.max(1, Math.ceil(heightPt * scale));
  return { effectiveDpi, scale, wasDownscaled, width, height };
}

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
    return role === 'white' || role === 'varnish' || role === 'dieline';
  });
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
      scaleMatrix,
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

  // 特色を含むページ: DrawDevice フィルターにより特色をプロセス CMYK チャンネルから厳密に分離する
  const cmykPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceCMYK, [0, 0, width, height], false);
  cmykPm.clear(0);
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
        // 白版・ニス・抜き型はプロセス版へ描かず、下の絵柄もノックアウトしない
        return { skip: true, cs: mupdf.ColorSpace.DeviceCMYK, color: [0, 0, 0, 0] };
      }
      // DeviceN にプロセス版が混在していればその成分だけ渡す。純特色なら CMYK をノックアウト（0,0,0,0）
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
    clipPath(path, evenOdd, ctm) {
      drawDev.clipPath(path, evenOdd, ctm);
    },
    clipStrokePath(path, stroke, ctm) {
      drawDev.clipStrokePath(path, stroke, ctm);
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
    clipText(text, ctm) {
      drawDev.clipText(text, ctm);
    },
    clipStrokeText(text, stroke, ctm) {
      drawDev.clipStrokeText(text, stroke, ctm);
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
    clipImageMask(image, ctm) {
      drawDev.clipImageMask(image, ctm);
    },
    popClip() {
      drawDev.popClip();
    },
    beginMask(bbox, luminosity, colorspace, color) {
      drawDev.beginMask(bbox, luminosity, colorspace, color as Color);
    },
    endMask() {
      drawDev.endMask();
    },
    beginGroup(bbox, colorspace, isolated, knockout, blendmode, alpha) {
      drawDev.beginGroup(bbox, colorspace, isolated, knockout, blendmode, alpha);
    },
    endGroup() {
      drawDev.endGroup();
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
  const isSpecialLayer =
    targetPlate.role === 'white' ||
    targetPlate.role === 'varnish' ||
    targetPlate.role === 'dieline';

  const grayPm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, width, height], false);
  grayPm.clear(255); // 白 = インキ濃度 0%
  const drawDev = new mupdf.DrawDevice(mupdf.Matrix.identity, grayPm);

  const mapSpotGray = (
    cs: ColorSpace | null,
    color: number[],
  ): { skip: boolean; grayValue: number } => {
    const { matched, tint, spotNames } = resolveSpotTint(cs, color, targetPlate.name);
    if (matched) {
      return { skip: false, grayValue: Math.max(0, Math.min(1, 1 - tint)) };
    }
    if (isSpecialLayer) {
      // 白版・ニス・抜き型は絵柄の上/下に独立層として存在するため、他オブジェクトでノックアウトしない
      return { skip: true, grayValue: 1 };
    }
    if (isSpecialNonKnockoutSpot(spotNames, roleByName)) {
      return { skip: true, grayValue: 1 };
    }
    // 絵柄特色の上にある他絵柄オブジェクトはノックアウト（白=濃度0%）
    return { skip: false, grayValue: 1 };
  };

  const filterDev = new mupdf.Device({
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
    clipPath(path, evenOdd, ctm) {
      drawDev.clipPath(path, evenOdd, ctm);
    },
    clipStrokePath(path, stroke, ctm) {
      drawDev.clipStrokePath(path, stroke, ctm);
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
    clipText(text, ctm) {
      drawDev.clipText(text, ctm);
    },
    clipStrokeText(text, stroke, ctm) {
      drawDev.clipStrokeText(text, stroke, ctm);
    },
    fillImageMask(image, ctm, colorspace, color, alpha) {
      const mapped = mapSpotGray(colorspace, color);
      if (!mapped.skip) {
        drawDev.fillImageMask(image, ctm, mupdf.ColorSpace.DeviceGray, [mapped.grayValue], alpha);
      }
    },
    clipImageMask(image, ctm) {
      drawDev.clipImageMask(image, ctm);
    },
    popClip() {
      drawDev.popClip();
    },
    beginMask(bbox, luminosity, colorspace, color) {
      drawDev.beginMask(bbox, luminosity, colorspace, color as Color);
    },
    endMask() {
      drawDev.endMask();
    },
    beginGroup(bbox, colorspace, isolated, knockout, blendmode, alpha) {
      drawDev.beginGroup(bbox, colorspace, isolated, knockout, blendmode, alpha);
    },
    endGroup() {
      drawDev.endGroup();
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
 * 指定ページの CMYK＋全特色のマルチチャンネル分版データを生成する。
 */
export async function renderPageSeparations(
  bytes: Uint8Array,
  pageIndex: number,
  plates: PlateInfo[],
  options: RenderPageOptions = {},
): Promise<PageSeparationData> {
  const targetDpi = options.targetDpi ?? DEFAULT_RENDER_DPI;
  const maxTotalPixels = options.maxTotalPixels ?? DEFAULT_MAX_TOTAL_PIXELS;

  const pdfDoc = openValidatedPdfDocument(bytes);
  try {
    const pageCount = pdfDoc.countPages();
    if (pageIndex < 0 || pageIndex >= pageCount) {
      throw new PreflightError(
        'INVALID_PAGE_INDEX',
        `ページ番号が範囲外です（指定: ${pageIndex + 1}, 総ページ数: ${pageCount}）。`,
        '存在するページ番号を指定してください。',
      );
    }

    const page = pdfDoc.loadPage(pageIndex);
    try {
      const { effectiveDpi, scale, wasDownscaled, width, height } = computeRenderScale(
        page,
        targetDpi,
        maxTotalPixels,
      );
      const scaleMatrix = mupdf.Matrix.scale(scale, scale);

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
  } finally {
    pdfDoc.destroy();
  }
}

export { compositeSeparations, sampleSeparationsAt } from './separationComposite';

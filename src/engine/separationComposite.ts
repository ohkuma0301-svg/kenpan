import { isArtworkPlateRole } from './plateClassifier';
import {
  EyedropperPlateValue,
  EyedropperSample,
  PageSeparationData,
  PlateInfo,
  SeparationCompositeOptions,
} from './types';

const WHITE_PSEUDO_COLORS: Record<'magenta' | 'cyan' | 'lime', [number, number, number]> = {
  magenta: [236, 72, 153],
  cyan: [6, 182, 212],
  lime: [132, 204, 22],
};

/**
 * 分版チャンネルデータから、表示 ON の版と白版可視化モードに従って高速に RGBA プレビュー画像を合成する。
 */
export function compositeSeparations(
  sepData: PageSeparationData,
  plates: PlateInfo[],
  options: SeparationCompositeOptions,
): Uint8ClampedArray {
  const { width, height, channels } = sepData;
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  const plateById = new Map<string, PlateInfo>(plates.map((p) => [p.id, p]));
  const visibleStandard: Array<{ data: Uint8Array; pr: number; pg: number; pb: number }> = [];
  const visibleWhite: Uint8Array[] = [];

  for (const ch of channels) {
    if (!options.visiblePlateIds.has(ch.plateId)) continue;
    const info = plateById.get(ch.plateId);
    if (!info) continue;
    if (info.role === 'white') {
      visibleWhite.push(ch.data);
    } else {
      visibleStandard.push({
        data: ch.data,
        pr: info.previewRgb[0] / 255,
        pg: info.previewRgb[1] / 255,
        pb: info.previewRgb[2] / 255,
      });
    }
  }

  const useChecker = options.whiteDisplayMode === 'checker';
  const pseudoRgb =
    options.whiteDisplayMode === 'magenta' ||
    options.whiteDisplayMode === 'cyan' ||
    options.whiteDisplayMode === 'lime'
      ? WHITE_PSEUDO_COLORS[options.whiteDisplayMode]
      : null;

  for (let y = 0; y < height; y += 1) {
    const checkerRow = (y >> 3) & 1;
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;

      let whiteTint = 0;
      for (let w = 0; w < visibleWhite.length; w += 1) {
        const val = visibleWhite[w][idx] / 255;
        if (val > whiteTint) whiteTint = val;
      }

      let baseR = 1;
      let baseG = 1;
      let baseB = 1;
      if (useChecker) {
        const isDark = (checkerRow ^ ((x >> 3) & 1)) === 1;
        const c = isDark ? 0.72 : 0.86;
        baseR = c * (1 - whiteTint) + 1.0 * whiteTint;
        baseG = c * (1 - whiteTint) + 1.0 * whiteTint;
        baseB = c * (1 - whiteTint) + 1.0 * whiteTint;
      }

      let r = baseR;
      let g = baseG;
      let b = baseB;
      for (let k = 0; k < visibleStandard.length; k += 1) {
        const raw = visibleStandard[k].data[idx];
        if (raw === 0) continue;
        const t = raw / 255;
        r *= 1 - t * (1 - visibleStandard[k].pr);
        g *= 1 - t * (1 - visibleStandard[k].pg);
        b *= 1 - t * (1 - visibleStandard[k].pb);
      }

      let outR = r * 255;
      let outG = g * 255;
      let outB = b * 255;

      if (pseudoRgb && whiteTint > 0.005) {
        const alpha = 0.55 * whiteTint;
        outR = outR * (1 - alpha) + pseudoRgb[0] * alpha;
        outG = outG * (1 - alpha) + pseudoRgb[1] * alpha;
        outB = outB * (1 - alpha) + pseudoRgb[2] * alpha;
      }

      const dst = idx * 4;
      rgba[dst] = Math.round(outR);
      rgba[dst + 1] = Math.round(outG);
      rgba[dst + 2] = Math.round(outB);
      rgba[dst + 3] = 255;
    }
  }

  return rgba;
}

/**
 * 分版データ上の指定ピクセル座標における各版の網点％と総インキ量（TAC：白版・ニス・抜き型除外）を返す。
 */
export function sampleSeparationsAt(
  sepData: PageSeparationData,
  plates: PlateInfo[],
  xPx: number,
  yPx: number,
): EyedropperSample {
  const clampedX = Math.max(0, Math.min(sepData.width - 1, Math.floor(xPx)));
  const clampedY = Math.max(0, Math.min(sepData.height - 1, Math.floor(yPx)));
  const idx = clampedY * sepData.width + clampedX;

  const channelById = new Map<string, Uint8Array>(
    sepData.channels.map((ch) => [ch.plateId, ch.data]),
  );

  let tacRaw = 0;
  const sampledPlates: EyedropperPlateValue[] = plates.map((plate) => {
    const ch = channelById.get(plate.id);
    const raw = ch ? ch[idx] : 0;
    const percent = Math.round((raw / 255) * 1000) / 10;
    if (isArtworkPlateRole(plate.role)) {
      tacRaw += percent;
    }
    return {
      plateId: plate.id,
      name: plate.name,
      role: plate.role,
      percent,
      previewRgb: plate.previewRgb,
    };
  });

  return {
    xPx: clampedX,
    yPx: clampedY,
    tacPercent: Math.round(tacRaw * 10) / 10,
    plates: sampledPlates,
  };
}

import {
  ReadResult,
  prepareZXingModule,
  readBarcodes,
} from 'zxing-wasm/reader';
import zxingReaderWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { computeInspectionAreaPt, intersectsBox } from './inspectionArea';
import { isArtworkPlateRole } from './plateClassifier';
import { resolveRuleSeverity } from './profiles';
import {
  BarcodeFormatType,
  BarcodePlateUsage,
  BoxRectPt,
  DetectedBarcode,
  PageGeometry,
  PageSeparationData,
  PlateInfo,
  PreflightIssue,
  PreflightRuleConfig,
  SeparationChannel,
} from './types';

let zxingInitialized: Promise<void> | null = null;

/**
 * zxing-wasm リーダーモジュールを完全オフライン（CDN 通信ゼロ）で初期化する。
 * - Node.js（Vitest 等）: node_modules 内のローカル .wasm をバイナリ読み込み
 * - ブラウザ / Web Worker: Vite がバンドルした同一オリジン URL を locateFile で返却
 */
async function ensureZxingReaderReady(): Promise<void> {
  if (zxingInitialized) return zxingInitialized;

  zxingInitialized = (async () => {
    const maybeNodeProcess = (
      globalThis as unknown as {
        process?: { versions?: { node?: string }; cwd?: () => string };
      }
    ).process;
    const isNode = Boolean(maybeNodeProcess?.versions?.node);

    if (isNode) {
      const fsMod = 'node:fs';
      const pathMod = 'node:path';
      const fs = (await import(/* @vite-ignore */ fsMod)) as {
        readFileSync: (filePath: string) => Uint8Array;
      };
      const path = (await import(/* @vite-ignore */ pathMod)) as {
        resolve: (...segments: string[]) => string;
      };
      const cwd = maybeNodeProcess?.cwd?.() ?? '.';
      const wasmPath = path.resolve(
        cwd,
        'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm',
      );
      const buf = fs.readFileSync(wasmPath);
      const wasmBinary = new Uint8Array(buf).buffer;
      prepareZXingModule({
        overrides: { wasmBinary },
        fireImmediately: false,
      });
    } else {
      prepareZXingModule({
        overrides: {
          locateFile: (fileName: string) =>
            fileName.endsWith('.wasm') ? zxingReaderWasmUrl : fileName,
        },
        fireImmediately: false,
      });
    }
  })();

  return zxingInitialized;
}

const EAN13_STD_WIDTH_MM = 95 * 0.33; // 31.35 mm（バー部のみ）
const EAN8_STD_WIDTH_MM = 67 * 0.33; // 22.11 mm（バー部のみ）

function normalizeBarcodeFormat(rawFormat: string): BarcodeFormatType | null {
  switch (rawFormat) {
    case 'EAN13':
    case 'EAN-13':
      return 'EAN-13';
    case 'EAN8':
    case 'EAN-8':
      return 'EAN-8';
    case 'ITF':
    case 'ITF14':
    case 'ITF-14':
      return 'ITF';
    case 'Code128':
    case 'Code 128':
      return 'Code128';
    case 'QRCode':
    case 'QRCodeModel1':
    case 'QRCodeModel2':
    case 'QR Code':
      return 'QRCode';
    default:
      return null;
  }
}

/**
 * モジュラス 10 ウェイト 3:1（EAN-13 / EAN-8 / ITF-14 標準）のチェックディジット検証。
 */
export function verifyMod10Weight3CheckDigit(digits: string): boolean {
  if (!/^\d+$/.test(digits) || digits.length < 2) return false;
  let sum = 0;
  const payloadLen = digits.length - 1;
  for (let i = 0; i < payloadLen; i += 1) {
    const digit = Number(digits[payloadLen - 1 - i]);
    const weight = i % 2 === 0 ? 3 : 1;
    sum += digit * weight;
  }
  const expected = (10 - (sum % 10)) % 10;
  return expected === Number(digits[payloadLen]);
}

export function verifyBarcodeCheckDigit(
  format: BarcodeFormatType,
  text: string,
  zxingValid: boolean,
): boolean | null {
  const clean = text.trim();
  if (format === 'EAN-13') {
    if (!zxingValid) return false;
    return clean.length === 13 ? verifyMod10Weight3CheckDigit(clean) : false;
  }
  if (format === 'EAN-8') {
    if (!zxingValid) return false;
    return clean.length === 8 ? verifyMod10Weight3CheckDigit(clean) : false;
  }
  if (format === 'ITF') {
    if (!zxingValid) return false;
    // 物流標準の ITF-14（14 桁）および GTIN 系 16/18 桁はモジュラス 10 ウェイト 3:1 で厳格検証
    if (clean.length === 14 || clean.length === 16 || clean.length === 18) {
      return verifyMod10Weight3CheckDigit(clean);
    }
    return true;
  }
  // Code128 / QRCode は ZXing の内部チェックサム・誤り訂正結果を反映
  return zxingValid ? null : false;
}

interface ArtworkSepEntry {
  plate: PlateInfo;
  channel: SeparationChannel;
}

/**
 * 絵柄版（白版・抜き型・ニス除外）のみからバーコード読取用の高コントラスト RGBA 画像と
 * 絵柄最大インキマップ（0..255）を生成する。
 * 単純合算ではなく最大値を使うことで、4 色リッチブラックのアンチエイリアス縁が膨張して白スペースが潰れるのを防ぐ。
 */
function buildArtworkScanImage(
  sepData: PageSeparationData,
  artworkEntries: ArtworkSepEntry[],
): { rgba: Uint8ClampedArray; maxInk: Uint8Array } {
  const pixelCount = sepData.width * sepData.height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const maxInk = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    let peak = 0;
    for (let c = 0; c < artworkEntries.length; c += 1) {
      const v = artworkEntries[c].channel.data[i];
      if (v > peak) peak = v;
    }
    maxInk[i] = peak;
    const lum = 255 - peak;
    const dst = i * 4;
    rgba[dst] = lum;
    rgba[dst + 1] = lum;
    rgba[dst + 2] = lum;
    rgba[dst + 3] = 255;
  }

  return { rgba, maxInk };
}

function dist2D(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/**
 * 検出バーコード領域内の「バー部（暗部）」で使われている絵柄版と代表網点 % を集計する。
 */
function analyzeBarcodePlateUsage(
  sepData: PageSeparationData,
  combinedInk: Uint8Array,
  artworkEntries: ArtworkSepEntry[],
  x0Px: number,
  y0Px: number,
  x1Px: number,
  y1Px: number,
): BarcodePlateUsage[] {
  const minX = Math.max(0, Math.floor(x0Px) + 1);
  const maxX = Math.min(sepData.width - 1, Math.ceil(x1Px) - 1);
  const minY = Math.max(0, Math.floor(y0Px) + 1);
  const maxY = Math.min(sepData.height - 1, Math.ceil(y1Px) - 1);

  if (maxX <= minX || maxY <= minY) return [];

  const chCount = artworkEntries.length;
  const sums = new Float64Array(chCount);
  const maxVals = new Uint8Array(chCount);
  let darkPixels = 0;

  // バー部ピクセル（絵柄合算インキ >= 30%）のみ対象に各版インキを集計
  const DARK_THRESHOLD = Math.round(0.3 * 255);
  for (let y = minY; y <= maxY; y += 1) {
    const rowOff = y * sepData.width;
    for (let x = minX; x <= maxX; x += 1) {
      const idx = rowOff + x;
      if (combinedInk[idx] < DARK_THRESHOLD) continue;
      darkPixels += 1;
      for (let c = 0; c < chCount; c += 1) {
        const v = artworkEntries[c].channel.data[idx];
        sums[c] += v;
        if (v > maxVals[c]) maxVals[c] = v;
      }
    }
  }

  if (darkPixels === 0) return [];

  const used: BarcodePlateUsage[] = [];
  for (let c = 0; c < chCount; c += 1) {
    const avgPercent = (sums[c] / darkPixels / 255) * 100;
    const maxPercent = (maxVals[c] / 255) * 100;
    // バー部平均 10% 以上（アンチエイリアスによる僅かな滲みは無視）で使用版とみなす
    if (avgPercent >= 10 && maxPercent >= 15) {
      used.push({
        plateId: artworkEntries[c].plate.id,
        plateName: artworkEntries[c].plate.name,
        percent: Math.round(avgPercent),
      });
    }
  }

  used.sort((a, b) => b.percent - a.percent);
  return used;
}

/**
 * 1 次元バーコードの左右方向クワイエットゾーン（絵柄までの最短距離 mm）を計測する。
 */
function measureLinearQuietZonesMm(
  sepData: PageSeparationData,
  combinedInk: Uint8Array,
  pos: ReadResult['position'],
  pxToMm: number,
): { leftMm: number; rightMm: number } {
  const tl = pos.topLeft;
  const tr = pos.topRight;
  const bl = pos.bottomLeft;
  const br = pos.bottomRight;

  const topLen = Math.max(1, dist2D(tl.x, tl.y, tr.x, tr.y));
  const ux = (tr.x - tl.x) / topLen;
  const uy = (tr.y - tl.y) / topLen;

  const maxScanPx = Math.ceil(12 / pxToMm);
  const INK_OBSTACLE_THRESHOLD = Math.round(0.12 * 255); // 12% 以上を絵柄とみなす
  const SAMPLE_STEPS = 7;

  const scanSide = (
    edgeStartX: number,
    edgeStartY: number,
    edgeEndX: number,
    edgeEndY: number,
    dirX: number,
    dirY: number,
  ): number => {
    let minClearPx = maxScanPx;

    // まずバーの端ピクセルを抜け出すため 1.5px 外側から計測開始
    for (let s = 0; s < SAMPLE_STEPS; s += 1) {
      // バー高さの中央 50%（0.25〜0.75）のみ走査し、HRI 数字や上下ガード突出の誤検知を避ける
      const t = 0.25 + (0.5 * s) / (SAMPLE_STEPS - 1);
      const baseX = edgeStartX + (edgeEndX - edgeStartX) * t;
      const baseY = edgeStartY + (edgeEndY - edgeStartY) * t;

      // 最初の 1〜2px はバー本体のアンチエイリアスの可能性があるため、一度白地へ出てから距離を測る
      let startOffset = 1;
      while (startOffset <= 3) {
        const sx = Math.round(baseX + dirX * startOffset);
        const sy = Math.round(baseY + dirY * startOffset);
        if (sx < 0 || sx >= sepData.width || sy < 0 || sy >= sepData.height) break;
        if (combinedInk[sy * sepData.width + sx] < INK_OBSTACLE_THRESHOLD) break;
        startOffset += 1;
      }

      let clearPx = maxScanPx;
      for (let d = 0; d < maxScanPx; d += 1) {
        const sx = Math.round(baseX + dirX * (startOffset + d));
        const sy = Math.round(baseY + dirY * (startOffset + d));
        if (sx < 0 || sx >= sepData.width || sy < 0 || sy >= sepData.height) {
          clearPx = d;
          break;
        }
        if (combinedInk[sy * sepData.width + sx] >= INK_OBSTACLE_THRESHOLD) {
          clearPx = d;
          break;
        }
      }

      if (clearPx < minClearPx) {
        minClearPx = clearPx;
      }
    }

    return minClearPx * pxToMm;
  };

  const leftMm = scanSide(tl.x, tl.y, bl.x, bl.y, -ux, -uy);
  const rightMm = scanSide(tr.x, tr.y, br.x, br.y, ux, uy);
  return { leftMm, rightMm };
}

/**
 * バーコード読取専用の任意高精細スキャン画像（例: 300 DPI の絵柄グレースケール）。
 * 省略時は sepData の解像度でスキャンする。
 */
export interface BarcodeScanSurface {
  width: number;
  height: number;
  effectiveDpi: number;
  rgba: Uint8ClampedArray;
}

/**
 * ページ分版データからバーコードを自動検出し、印刷適性（チェックディジット・単色版・倍率/サイズ・余白）を判定する。
 */
export async function analyzePageBarcodes(
  sepData: PageSeparationData,
  geometry: PageGeometry,
  plates: PlateInfo[],
  ruleConfig: PreflightRuleConfig,
  highResScanSurface?: BarcodeScanSurface,
): Promise<{ barcodes: DetectedBarcode[]; issues: PreflightIssue[] }> {
  const plateMap = new Map(plates.map((p) => [p.id, p]));
  const artworkEntries: ArtworkSepEntry[] = [];
  for (const ch of sepData.channels) {
    const plate = plateMap.get(ch.plateId);
    if (plate && isArtworkPlateRole(plate.role)) {
      artworkEntries.push({ plate, channel: ch });
    }
  }

  if (artworkEntries.length === 0) {
    return { barcodes: [], issues: [] };
  }

  await ensureZxingReaderReady();

  const { rgba: sepRgba, maxInk } = buildArtworkScanImage(sepData, artworkEntries);
  const scanWidth = highResScanSurface?.width ?? sepData.width;
  const scanHeight = highResScanSurface?.height ?? sepData.height;
  const scanDpi = highResScanSurface?.effectiveDpi ?? sepData.effectiveDpi;
  const scanRgba = highResScanSurface?.rgba ?? sepRgba;

  const imageDataLike = {
    data: scanRgba,
    width: scanWidth,
    height: scanHeight,
    colorSpace: 'srgb',
  } as ImageData;

  const rawResults = await readBarcodes(imageDataLike, {
    formats: ['EAN13', 'EAN8', 'ITF', 'Code128', 'QRCode'],
    tryHarder: true,
    tryRotate: true,
    tryInvert: false,
    returnErrors: true,
    maxNumberOfSymbols: 32,
  });

  const inspectionArea = computeInspectionAreaPt(geometry, ruleConfig);
  const scanPxToPt = 72 / scanDpi;
  const scanPxToMm = 25.4 / scanDpi;
  const sepPxPerScanPx = sepData.effectiveDpi / scanDpi;
  const sepPxToMm = 25.4 / sepData.effectiveDpi;
  const pageNum = geometry.pageNumber;

  const barcodes: DetectedBarcode[] = [];
  const issues: PreflightIssue[] = [];

  const checkDigitSeverity = resolveRuleSeverity(ruleConfig, 'barcodeCheckDigit');
  const multiPlateSeverity = resolveRuleSeverity(ruleConfig, 'barcodeMultiPlate');
  const sizeSeverity = resolveRuleSeverity(ruleConfig, 'barcodeSize');
  const quietZoneSeverity = resolveRuleSeverity(ruleConfig, 'barcodeQuietZone');

  let seq = 0;
  for (const raw of rawResults) {
    const format = normalizeBarcodeFormat(raw.format);
    if (!format) continue;
    // returnErrors によりノイズが極端な空文字で返るケースを除外
    if (!raw.text || raw.text.trim().length === 0) continue;

    const pos = raw.position;
    const xs = [pos.topLeft.x, pos.topRight.x, pos.bottomRight.x, pos.bottomLeft.x];
    const ys = [pos.topLeft.y, pos.topRight.y, pos.bottomRight.y, pos.bottomLeft.y];
    const x0ScanPx = Math.min(...xs);
    const y0ScanPx = Math.min(...ys);
    const x1ScanPx = Math.max(...xs);
    const y1ScanPx = Math.max(...ys);

    const bboxPt: BoxRectPt = {
      x0: x0ScanPx * scanPxToPt,
      y0: y0ScanPx * scanPxToPt,
      x1: x1ScanPx * scanPxToPt,
      y1: y1ScanPx * scanPxToPt,
    };

    if (!intersectsBox(bboxPt, inspectionArea)) {
      continue;
    }

    const widthPx =
      (dist2D(pos.topLeft.x, pos.topLeft.y, pos.topRight.x, pos.topRight.y) +
        dist2D(pos.bottomLeft.x, pos.bottomLeft.y, pos.bottomRight.x, pos.bottomRight.y)) /
      2;
    const heightPx =
      (dist2D(pos.topLeft.x, pos.topLeft.y, pos.bottomLeft.x, pos.bottomLeft.y) +
        dist2D(pos.topRight.x, pos.topRight.y, pos.bottomRight.x, pos.bottomRight.y)) /
      2;
    const widthMm = widthPx * scanPxToMm;
    const heightMm = heightPx * scanPxToMm;

    let magnification: number | undefined;
    if (format === 'EAN-13') {
      magnification = widthMm / EAN13_STD_WIDTH_MM;
    } else if (format === 'EAN-8') {
      magnification = widthMm / EAN8_STD_WIDTH_MM;
    }

    const checkDigitValid = verifyBarcodeCheckDigit(format, raw.text, raw.isValid);
    const usedArtworkPlates = analyzeBarcodePlateUsage(
      sepData,
      maxInk,
      artworkEntries,
      x0ScanPx * sepPxPerScanPx,
      y0ScanPx * sepPxPerScanPx,
      x1ScanPx * sepPxPerScanPx,
      y1ScanPx * sepPxPerScanPx,
    );

    let quietZoneLeftMm: number | undefined;
    let quietZoneRightMm: number | undefined;
    let quietZoneRequiredMm: number | undefined;

    if (format !== 'QRCode') {
      const sepPos: ReadResult['position'] = {
        topLeft: { x: pos.topLeft.x * sepPxPerScanPx, y: pos.topLeft.y * sepPxPerScanPx },
        topRight: { x: pos.topRight.x * sepPxPerScanPx, y: pos.topRight.y * sepPxPerScanPx },
        bottomRight: {
          x: pos.bottomRight.x * sepPxPerScanPx,
          y: pos.bottomRight.y * sepPxPerScanPx,
        },
        bottomLeft: {
          x: pos.bottomLeft.x * sepPxPerScanPx,
          y: pos.bottomLeft.y * sepPxPerScanPx,
        },
      };
      const qz = measureLinearQuietZonesMm(sepData, maxInk, sepPos, sepPxToMm);
      quietZoneLeftMm = qz.leftMm;
      quietZoneRightMm = qz.rightMm;
      if (format === 'EAN-13') {
        // EAN-13 は左 11X・右 7X。比較指標として最小側 7X と左側 11X を個別評価
        quietZoneRequiredMm = (widthMm / 95) * 11;
      } else if (format === 'EAN-8') {
        quietZoneRequiredMm = (widthMm / 67) * 7;
      } else {
        quietZoneRequiredMm = Math.max(2.0, widthMm * 0.08);
      }
    }

    seq += 1;
    const barcodeId = `p${pageNum}-bc-${seq}`;
    const detected: DetectedBarcode = {
      id: barcodeId,
      pageNumber: pageNum,
      format,
      text: raw.text,
      bboxPt,
      widthMm,
      heightMm,
      magnification,
      checkDigitValid,
      usedArtworkPlates,
      quietZoneLeftMm,
      quietZoneRightMm,
      quietZoneRequiredMm,
    };
    barcodes.push(detected);

    // ① チェックディジット不正
    if (checkDigitValid === false && checkDigitSeverity) {
      issues.push({
        id: `${barcodeId}-check-digit`,
        ruleId: 'barcode-check-digit-invalid',
        pageNumber: pageNum,
        severity: checkDigitSeverity,
        category: 'barcode',
        title: `バーコードのチェックディジットが不正です（${format}）`,
        detail: `${format}「${raw.text}」のチェックディジット（検算桁）が規格と一致しません。POS や物流スキャナで読み取りエラーとなる恐れがあります。`,
        measuredValue: raw.text,
        thresholdValue: '規格チェックディジット一致',
        recommendation:
          'バーコード生成ソフトまたは PackEdge / Illustrator のバーコード機能で正しいチェックディジットを再計算し、バーコードを再生成してください。',
        bboxPt,
      });
    }

    // ② 複数版掛け合わせ（リッチブラック・4 色スミ等）
    if (usedArtworkPlates.length >= 2 && multiPlateSeverity) {
      const plateDesc = usedArtworkPlates
        .map((p) => `${p.plateName} ${p.percent}%`)
        .join(' + ');
      issues.push({
        id: `${barcodeId}-multi-plate`,
        ruleId: 'barcode-multi-plate',
        pageNumber: pageNum,
        severity: multiPlateSeverity,
        category: 'barcode',
        title: `バーコードが複数版掛け合わせになっています（${format}）`,
        detail: `${format}「${raw.text}」のバー部分が ${usedArtworkPlates.length} 版の掛け合わせ（${plateDesc}）で構成されています。見当ズレによりバー幅が太り、読み取り不能になるリスクが高い状態です。`,
        measuredValue: `${usedArtworkPlates.length} 版（${plateDesc}）`,
        thresholdValue: '絵柄 1 版単色（K100% または単一濃色特色）',
        recommendation:
          'バーコードの色指定を K 100% 単色（CMY 0%）、またはコントラストの高い単一特色 1 版に変更してください（白版全面下引きは問題ありません）。',
        bboxPt,
      });
    }

    // ③ 規格倍率・最小サイズチェック
    if (sizeSeverity) {
      if ((format === 'EAN-13' || format === 'EAN-8') && magnification !== undefined) {
        if (magnification < ruleConfig.minJanMagnification) {
          issues.push({
            id: `${barcodeId}-size`,
            ruleId: 'barcode-size-too-small',
            pageNumber: pageNum,
            severity: sizeSeverity,
            category: 'barcode',
            title: `バーコードの倍率が基準未満です（${format}: 約 ${magnification.toFixed(2)} 倍）`,
            detail: `${format}「${raw.text}」の実寸バー幅が ${widthMm.toFixed(1)} mm（標準比 約 ${(magnification * 100).toFixed(0)}%）となっており、基準倍率 ${ruleConfig.minJanMagnification.toFixed(2)} 倍を下回っています。`,
            measuredValue: `${magnification.toFixed(2)} 倍 (${widthMm.toFixed(1)} mm)`,
            thresholdValue: `${ruleConfig.minJanMagnification.toFixed(2)} 倍以上`,
            recommendation:
              '印刷時のインキ太り（バーゲイン）を考慮し、JAN/EAN コードは原則 0.80 倍以上に拡大するか、印刷方式に応じたバー幅調整（BWR）を施してください。',
            bboxPt,
          });
        }
      } else if (format === 'QRCode') {
        const minEdge = Math.min(widthMm, heightMm);
        if (minEdge < ruleConfig.minQrSizeMm) {
          issues.push({
            id: `${barcodeId}-size`,
            ruleId: 'barcode-size-too-small',
            pageNumber: pageNum,
            severity: sizeSeverity,
            category: 'barcode',
            title: `QR コードのサイズが基準未満です（${widthMm.toFixed(1)}×${heightMm.toFixed(1)} mm）`,
            detail: `QRCode「${raw.text}」の実寸が ${widthMm.toFixed(1)} × ${heightMm.toFixed(1)} mm で、最小目安 ${ruleConfig.minQrSizeMm.toFixed(1)} mm を下回っています。`,
            measuredValue: `${minEdge.toFixed(1)} mm`,
            thresholdValue: `${ruleConfig.minQrSizeMm.toFixed(1)} mm 以上`,
            recommendation:
              'スマートフォンやスキャナでの読み取り安定性を確保するため、QR コードサイズを拡大するか URL 短縮等でバージョン（セル数）を下げてください。',
            bboxPt,
          });
        }
      }
    }

    // ④ クワイエットゾーン（左右余白）不足チェック
    if (
      quietZoneSeverity &&
      quietZoneLeftMm !== undefined &&
      quietZoneRightMm !== undefined
    ) {
      const moduleMm =
        format === 'EAN-13' ? widthMm / 95 : format === 'EAN-8' ? widthMm / 67 : widthMm * 0.01;
      const reqLeftMm =
        format === 'EAN-13'
          ? 11 * moduleMm
          : format === 'EAN-8'
            ? 7 * moduleMm
            : Math.max(2.0, widthMm * 0.08);
      const reqRightMm =
        format === 'EAN-13' || format === 'EAN-8'
          ? 7 * moduleMm
          : Math.max(2.0, widthMm * 0.08);

      // ラスタライズ・アンチエイリアス誤差を吸収するため規定の 75% 未満を不足判定
      const leftShort = quietZoneLeftMm < reqLeftMm * 0.75;
      const rightShort = quietZoneRightMm < reqRightMm * 0.75;

      if (leftShort || rightShort) {
        const sides = [leftShort ? '左' : null, rightShort ? '右' : null]
          .filter(Boolean)
          .join('・');
        issues.push({
          id: `${barcodeId}-quiet-zone`,
          ruleId: 'barcode-quiet-zone-insufficient',
          pageNumber: pageNum,
          severity: quietZoneSeverity,
          category: 'barcode',
          title: `バーコードのクワイエットゾーン（${sides}余白）が不足しています（${format}）`,
          detail: `${format}「${raw.text}」の左右余白が 左 ${quietZoneLeftMm.toFixed(1)} mm / 右 ${quietZoneRightMm.toFixed(1)} mm です（目安: 左 ${reqLeftMm.toFixed(1)} mm / 右 ${reqRightMm.toFixed(1)} mm 以上）。バーの近傍に絵柄・罫線・文字が近接しています。`,
          measuredValue: `左 ${quietZoneLeftMm.toFixed(1)} mm / 右 ${quietZoneRightMm.toFixed(1)} mm`,
          thresholdValue: `左 ${reqLeftMm.toFixed(1)} mm / 右 ${reqRightMm.toFixed(1)} mm 以上`,
          recommendation:
            'バーコード左右のクワイエットゾーン（白余白）を確保するため、近接するデザイン要素・枠線を離すか白窓（白地）を広げてください。',
          bboxPt,
        });
      }
    }
  }

  return { barcodes, issues };
}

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
 * - Node.js（Vitest 等）: createRequire によりローカル .wasm パスを解決してバイナリ読み込み
 * - ブラウザ / Web Worker: Vite がバンドルした同一オリジン URL を絶対 URL 解決して返却
 * 初期化失敗時はキャッシュをクリアし、後続呼び出しでリトライ可能にする。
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
      const moduleMod = 'node:module';
      const fs = (await import(/* @vite-ignore */ fsMod)) as {
        readFileSync: (filePath: string) => Uint8Array;
      };
      const nodeModule = (await import(/* @vite-ignore */ moduleMod)) as {
        createRequire: (url: string) => { resolve: (id: string) => string };
      };
      const req = nodeModule.createRequire(import.meta.url);
      const wasmPath = req.resolve('zxing-wasm/reader/zxing_reader.wasm');
      const buf = fs.readFileSync(wasmPath);
      const wasmBinary = new Uint8Array(buf).buffer;
      prepareZXingModule({
        overrides: { wasmBinary },
        fireImmediately: false,
      });
    } else {
      const resolvedWasmUrl = (() => {
        try {
          if (typeof self !== 'undefined' && self.location?.href) {
            return new URL(zxingReaderWasmUrl, self.location.href).href;
          }
        } catch {
          // fallback to raw asset URL
        }
        return zxingReaderWasmUrl;
      })();
      prepareZXingModule({
        overrides: {
          locateFile: (fileName: string) =>
            fileName.endsWith('.wasm') ? resolvedWasmUrl : fileName,
        },
        fireImmediately: false,
      });
    }
  })().catch((err) => {
    zxingInitialized = null;
    throw err;
  });

  return zxingInitialized;
}

const EAN13_STD_WIDTH_MM = 95 * 0.33; // 31.35 mm（バー部のみ）
const EAN8_STD_WIDTH_MM = 67 * 0.33; // 22.11 mm（バー部のみ）
const QUIET_ZONE_RASTER_TOLERANCE_MM = 0.35;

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
    // 物流標準の ITF-14（14 桁）および GTIN 系 16/18 桁のみモジュラス 10 ウェイト 3:1 で厳格検証
    // それ以外の任意偶数桁 ITF は規格上の固定チェックディジットがないため null（対象外）とする
    if (clean.length === 14 || clean.length === 16 || clean.length === 18) {
      return verifyMod10Weight3CheckDigit(clean);
    }
    return null;
  }
  // Code128 / QRCode は ZXing の内部チェックサム・誤り訂正結果を反映
  return zxingValid ? null : false;
}

interface ArtworkSepEntry {
  plate: PlateInfo;
  channel: SeparationChannel;
}

/**
 * 絵柄版（白版・抜き型・ニス除外）のピクセルごと最大インキ濃度マップ（0..255）を生成する。
 */
function buildArtworkMaxInk(
  sepData: PageSeparationData,
  artworkEntries: ArtworkSepEntry[],
): Uint8Array {
  const pixelCount = sepData.width * sepData.height;
  const maxInk = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    let peak = 0;
    for (let c = 0; c < artworkEntries.length; c += 1) {
      const v = artworkEntries[c].channel.data[i];
      if (v > peak) peak = v;
    }
    maxInk[i] = peak;
  }

  return maxInk;
}

/**
 * highResScanSurface が省略された場合のみ、maxInk からバーコード読取用 RGBA 画像を生成する。
 */
function buildScanRgbaFromMaxInk(maxInk: Uint8Array): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(maxInk.length * 4);
  for (let i = 0; i < maxInk.length; i += 1) {
    const lum = 255 - maxInk[i];
    const dst = i * 4;
    rgba[dst] = lum;
    rgba[dst + 1] = lum;
    rgba[dst + 2] = lum;
    rgba[dst + 3] = 255;
  }
  return rgba;
}

function dist2D(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/**
 * 検出バーコード領域内の「バー部（暗部）」で使われている絵柄版と代表網点 % を集計する。
 */
function analyzeBarcodePlateUsage(
  sepData: PageSeparationData,
  maxInk: Uint8Array,
  artworkEntries: ArtworkSepEntry[],
  x0Px: number,
  y0Px: number,
  x1Px: number,
  y1Px: number,
): BarcodePlateUsage[] {
  const rawMinX = Math.max(0, Math.floor(x0Px));
  const rawMaxX = Math.min(sepData.width - 1, Math.ceil(x1Px));
  const rawMinY = Math.max(0, Math.floor(y0Px));
  const rawMaxY = Math.min(sepData.height - 1, Math.ceil(y1Px));

  // 幅・高さが十分にある場合のみ端 1px のアンチエイリアスを除外し、極細ライン領域でも見逃さない
  const minX = rawMaxX - rawMinX >= 4 ? rawMinX + 1 : rawMinX;
  const maxX = rawMaxX - rawMinX >= 4 ? rawMaxX - 1 : rawMaxX;
  const minY = rawMaxY - rawMinY >= 4 ? rawMinY + 1 : rawMinY;
  const maxY = rawMaxY - rawMinY >= 4 ? rawMaxY - 1 : rawMaxY;

  if (maxX < minX || maxY < minY) return [];

  const chCount = artworkEntries.length;
  const sums = new Float64Array(chCount);
  const maxVals = new Uint8Array(chCount);
  let darkPixels = 0;

  // バー中心部ピクセル（絵柄最大インキ >= 35%）を対象に各版インキを集計
  const DARK_THRESHOLD = Math.round(0.35 * 255);
  for (let y = minY; y <= maxY; y += 1) {
    const rowOff = y * sepData.width;
    for (let x = minX; x <= maxX; x += 1) {
      const idx = rowOff + x;
      if (maxInk[idx] < DARK_THRESHOLD) continue;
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
    // 軽微な色変換残り（CMY 6〜9% 混入）も含めて複数版掛け合わせを検出
    if (avgPercent >= 6 && maxPercent >= 10) {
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
 * バー端のアンチエイリアス 1px のみ飛ばし、直近の細線枠・罫線を確実に検出する。
 */
function measureLinearQuietZonesMm(
  width: number,
  height: number,
  sampleDarknessAt: (x: number, y: number) => number,
  pos: ReadResult['position'],
  pxToMm: number,
): { leftMm: number; rightMm: number } | null {
  if (!Number.isFinite(pxToMm) || pxToMm <= 0) return null;

  const tl = pos.topLeft;
  const tr = pos.topRight;
  const bl = pos.bottomLeft;
  const br = pos.bottomRight;

  const topLen = dist2D(tl.x, tl.y, tr.x, tr.y);
  if (!Number.isFinite(topLen) || topLen < 1) return null;

  const ux = (tr.x - tl.x) / topLen;
  const uy = (tr.y - tl.y) / topLen;

  const maxScanPx = Math.min(2000, Math.ceil(12 / pxToMm));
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

    for (let s = 0; s < SAMPLE_STEPS; s += 1) {
      // バー高さの中央 50%（0.25〜0.75）を走査し、HRI 数字や上下ガード突出を避ける
      const t = 0.25 + (0.5 * s) / (SAMPLE_STEPS - 1);
      const baseX = edgeStartX + (edgeEndX - edgeStartX) * t;
      const baseY = edgeStartY + (edgeEndY - edgeStartY) * t;

      // バー外縁のアンチエイリアス 1px のみ超えた地点（offset = 1.5px）から計測開始。
      // 密着した細線枠（0.2mm 等）を飛び越さないよう多段階スキップは行わない。
      const startOffset = 1.5;
      let clearPx = maxScanPx;
      for (let d = 0; d < maxScanPx; d += 1) {
        const sx = Math.round(baseX + dirX * (startOffset + d));
        const sy = Math.round(baseY + dirY * (startOffset + d));
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
          clearPx = d;
          break;
        }
        if (sampleDarknessAt(sx, sy) >= INK_OBSTACLE_THRESHOLD) {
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
  if (
    sepData.width <= 0 ||
    sepData.height <= 0 ||
    !Number.isFinite(sepData.effectiveDpi) ||
    sepData.effectiveDpi <= 0
  ) {
    return { barcodes: [], issues: [] };
  }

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

  const maxInk = buildArtworkMaxInk(sepData, artworkEntries);
  const useHighRes =
    Boolean(highResScanSurface) &&
    highResScanSurface!.width > 0 &&
    highResScanSurface!.height > 0 &&
    Number.isFinite(highResScanSurface!.effectiveDpi) &&
    highResScanSurface!.effectiveDpi > 0;

  const scanWidth = useHighRes ? highResScanSurface!.width : sepData.width;
  const scanHeight = useHighRes ? highResScanSurface!.height : sepData.height;
  const scanDpi = useHighRes ? highResScanSurface!.effectiveDpi : sepData.effectiveDpi;
  const scanRgba = useHighRes ? highResScanSurface!.rgba : buildScanRgbaFromMaxInk(maxInk);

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
  const pageNum = geometry.pageNumber;

  const sampleScanDarkness = (x: number, y: number): number => {
    if (useHighRes) {
      return 255 - scanRgba[(y * scanWidth + x) * 4];
    }
    return maxInk[y * sepData.width + x];
  };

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

    // returnErrors によりノイズが極端な空文字で返るケースを除外（ただし ChecksumError は報告対象）
    const isChecksumErr = !raw.isValid && /checksum/i.test(raw.error ?? '');
    const decodedText = raw.text?.trim() ?? '';
    if (decodedText.length === 0 && !isChecksumErr) continue;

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

    const checkDigitValid = isChecksumErr
      ? false
      : verifyBarcodeCheckDigit(format, decodedText, raw.isValid);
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
    let quietZoneRequiredLeftMm: number | undefined;
    let quietZoneRequiredRightMm: number | undefined;

    if (format !== 'QRCode') {
      const qz = measureLinearQuietZonesMm(
        scanWidth,
        scanHeight,
        sampleScanDarkness,
        pos,
        scanPxToMm,
      );
      if (qz) {
        quietZoneLeftMm = qz.leftMm;
        quietZoneRightMm = qz.rightMm;
        if (format === 'EAN-13') {
          const moduleMm = widthMm / 95;
          quietZoneRequiredLeftMm = 11 * moduleMm;
          quietZoneRequiredRightMm = 7 * moduleMm;
        } else if (format === 'EAN-8') {
          const moduleMm = widthMm / 67;
          quietZoneRequiredLeftMm = 7 * moduleMm;
          quietZoneRequiredRightMm = 7 * moduleMm;
        } else {
          const req = Math.max(2.0, widthMm * 0.08);
          quietZoneRequiredLeftMm = req;
          quietZoneRequiredRightMm = req;
        }
      }
    }

    seq += 1;
    const barcodeId = `p${pageNum}-bc-${seq}`;
    const displayText = decodedText || '(チェックディジット不正)';
    const detected: DetectedBarcode = {
      id: barcodeId,
      pageNumber: pageNum,
      format,
      text: displayText,
      bboxPt,
      widthMm,
      heightMm,
      magnification,
      checkDigitValid,
      usedArtworkPlates,
      quietZoneLeftMm,
      quietZoneRightMm,
      quietZoneRequiredLeftMm,
      quietZoneRequiredRightMm,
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
        barcodeId,
        title: `バーコードのチェックディジットが不正です（${format}）`,
        detail: `${format}「${displayText}」のチェックディジット（検算桁）が規格と一致しません。POS や物流スキャナで読み取りエラーとなる恐れがあります。`,
        measuredValue: displayText,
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
        barcodeId,
        title: `バーコードが複数版掛け合わせになっています（${format}）`,
        detail: `${format}「${displayText}」のバー部分が ${usedArtworkPlates.length} 版の掛け合わせ（${plateDesc}）で構成されています。見当ズレによりバー幅が太り、読み取り不能になるリスクが高い状態です。`,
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
            barcodeId,
            title: `バーコードの倍率が基準未満です（${format}: 約 ${magnification.toFixed(2)} 倍）`,
            detail: `${format}「${displayText}」の実寸バー幅が ${widthMm.toFixed(1)} mm（標準比 約 ${(magnification * 100).toFixed(0)}%）となっており、基準倍率 ${ruleConfig.minJanMagnification.toFixed(2)} 倍を下回っています。`,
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
            barcodeId,
            title: `QR コードのサイズが基準未満です（${widthMm.toFixed(1)}×${heightMm.toFixed(1)} mm）`,
            detail: `QRCode「${displayText}」の実寸が ${widthMm.toFixed(1)} × ${heightMm.toFixed(1)} mm で、最小目安 ${ruleConfig.minQrSizeMm.toFixed(1)} mm を下回っています。`,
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
      quietZoneRightMm !== undefined &&
      quietZoneRequiredLeftMm !== undefined &&
      quietZoneRequiredRightMm !== undefined
    ) {
      // ラスタライズ 1〜2px 誤差分（固定 0.35mm）のみ許容し、規定余白を下回る場合を確実に検出
      const leftShort = quietZoneLeftMm < quietZoneRequiredLeftMm - QUIET_ZONE_RASTER_TOLERANCE_MM;
      const rightShort =
        quietZoneRightMm < quietZoneRequiredRightMm - QUIET_ZONE_RASTER_TOLERANCE_MM;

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
          barcodeId,
          title: `バーコードのクワイエットゾーン（${sides}余白）が不足しています（${format}）`,
          detail: `${format}「${displayText}」の左右余白が 左 ${quietZoneLeftMm.toFixed(1)} mm / 右 ${quietZoneRightMm.toFixed(1)} mm です（目安: 左 ${quietZoneRequiredLeftMm.toFixed(1)} mm / 右 ${quietZoneRequiredRightMm.toFixed(1)} mm 以上）。バーの近傍に絵柄・罫線・文字が近接しています。`,
          measuredValue: `左 ${quietZoneLeftMm.toFixed(1)} mm / 右 ${quietZoneRightMm.toFixed(1)} mm`,
          thresholdValue: `左 ${quietZoneRequiredLeftMm.toFixed(1)} mm / 右 ${quietZoneRequiredRightMm.toFixed(1)} mm 以上`,
          recommendation:
            'バーコード左右のクワイエットゾーン（白余白）を確保するため、近接するデザイン要素・枠線を離すか白窓（白地）を広げてください。',
          bboxPt,
        });
      }
    }
  }

  return { barcodes, issues };
}

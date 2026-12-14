import mupdf, {
  ColorSpace,
  Font,
  Matrix,
  PDFObject,
  PDFPage,
  Rect,
  StrokeState,
  Text,
} from 'mupdf';
import { EskoInkEntry } from './eskoXmp';
import { computeInspectionAreaPt, intersectsBox } from './inspectionArea';
import {
  PROCESS_PLATES,
  RawPlateRecord,
  classifyPlate,
  cmykToPreviewRgb,
  isProcessPlateName,
  matchesAnyPlateKeyword,
  mergePlateRecord,
  parseSpotNamesFromColorSpaceName,
} from './plateClassifier';
import { resolveRuleSeverity } from './profiles';
import {
  BoxRectPt,
  PageGeometry,
  PlateRoleOverrides,
  PreflightIssue,
  PreflightRuleConfig,
} from './types';

interface FontEmbeddingInfo {
  baseFont: string;
  embedded: boolean;
}

interface SpotPreviewColor {
  rgb: [number, number, number];
}

function normalizeRect(rect: Rect, mediaRect: Rect): BoxRectPt {
  const [mx0, my0] = mediaRect;
  const x0 = Math.min(rect[0], rect[2]) - mx0;
  const y0 = Math.min(rect[1], rect[3]) - my0;
  const x1 = Math.max(rect[0], rect[2]) - mx0;
  const y1 = Math.max(rect[1], rect[3]) - my0;
  return { x0, y0, x1, y1 };
}

function transformUnitSquareBounds(ctm: Matrix, mediaRect: Rect): BoxRectPt {
  const [a, b, c, d, e, f] = ctm;
  const xs = [e, a + e, c + e, a + c + e];
  const ys = [f, b + f, d + f, b + d + f];
  return normalizeRect(
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    mediaRect,
  );
}

function inspectFontDescriptorEmbedded(descriptor: PDFObject): boolean {
  if (descriptor.isNull() || !descriptor.isDictionary()) return false;
  return (
    !descriptor.get('FontFile').isNull() ||
    !descriptor.get('FontFile2').isNull() ||
    !descriptor.get('FontFile3').isNull()
  );
}

function walkResourcesAndForms(
  resources: PDFObject,
  visitor: (res: PDFObject) => void,
  visited = new Set<number>(),
): void {
  if (resources.isNull() || !resources.isDictionary()) return;
  visitor(resources);

  const xobjects = resources.get('XObject');
  if (xobjects.isNull() || !xobjects.isDictionary()) return;
  xobjects.forEach((xobj) => {
    if (xobj.isNull()) return;
    const objNum = xobj.isIndirect() ? xobj.asIndirect() : -1;
    if (objNum > 0) {
      if (visited.has(objNum)) return;
      visited.add(objNum);
    }
    if (!xobj.isDictionary()) return;
    const subtype = xobj.get('Subtype');
    if (!subtype.isNull() && subtype.asName() === 'Form') {
      walkResourcesAndForms(xobj.get('Resources'), visitor, visited);
    }
  });
}

function collectFontEmbeddingMap(resources: PDFObject): Map<string, FontEmbeddingInfo> {
  const map = new Map<string, FontEmbeddingInfo>();
  walkResourcesAndForms(resources, (res) => {
    const fonts = res.get('Font');
    if (fonts.isNull() || !fonts.isDictionary()) return;
    fonts.forEach((fontObj) => {
      if (fontObj.isNull() || !fontObj.isDictionary()) return;
      const baseFontObj = fontObj.get('BaseFont');
      if (baseFontObj.isNull()) return;
      const rawName = baseFontObj.asName() || baseFontObj.asString();
      if (!rawName) return;

      let embedded = false;
      const directDesc = fontObj.get('FontDescriptor');
      if (!directDesc.isNull()) {
        embedded = inspectFontDescriptorEmbedded(directDesc);
      } else {
        const descendants = fontObj.get('DescendantFonts');
        if (!descendants.isNull() && descendants.isArray() && descendants.length > 0) {
          const cidFont = descendants.get(0);
          if (!cidFont.isNull() && cidFont.isDictionary()) {
            embedded = inspectFontDescriptorEmbedded(cidFont.get('FontDescriptor'));
          }
        }
      }

      const cleanName = rawName.replace(/^[A-Z]{6}\+/, '');
      const info: FontEmbeddingInfo = { baseFont: cleanName, embedded };
      map.set(rawName, info);
      map.set(cleanName, info);
    });
  });
  return map;
}

function extractSpotPreviewColorFromArray(csObj: PDFObject): [number, number, number] | null {
  if (!csObj.isArray() || csObj.length < 4) return null;
  const altCs = csObj.get(2);
  const tintFn = csObj.get(3);
  if (tintFn.isNull() || !tintFn.isDictionary()) return null;
  const c1 = tintFn.get('C1');
  if (c1.isNull() || !c1.isArray()) return null;

  const altName = altCs.isName() ? altCs.asName() : '';
  if (altName === 'DeviceCMYK' && c1.length >= 4) {
    return cmykToPreviewRgb(
      c1.get(0).asNumber(),
      c1.get(1).asNumber(),
      c1.get(2).asNumber(),
      c1.get(3).asNumber(),
    );
  }
  if (altName === 'DeviceRGB' && c1.length >= 3) {
    return [
      Math.round(Math.max(0, Math.min(1, c1.get(0).asNumber())) * 255),
      Math.round(Math.max(0, Math.min(1, c1.get(1).asNumber())) * 255),
      Math.round(Math.max(0, Math.min(1, c1.get(2).asNumber())) * 255),
    ];
  }
  if (altName === 'DeviceGray' && c1.length >= 1) {
    const g = Math.round(Math.max(0, Math.min(1, c1.get(0).asNumber())) * 255);
    return [g, g, g];
  }
  return null;
}

function collectSpotPreviewColors(resources: PDFObject): Map<string, SpotPreviewColor> {
  const map = new Map<string, SpotPreviewColor>();
  walkResourcesAndForms(resources, (res) => {
    const csDict = res.get('ColorSpace');
    if (csDict.isNull() || !csDict.isDictionary()) return;
    csDict.forEach((csObj) => {
      if (csObj.isNull() || !csObj.isArray() || csObj.length < 2) return;
      const csType = csObj.get(0).asName();
      if (csType === 'Separation') {
        const spotName = csObj.get(1).asName() || csObj.get(1).asString();
        if (!spotName || spotName === 'All' || spotName === 'None') return;
        const rgb = extractSpotPreviewColorFromArray(csObj);
        if (rgb) {
          map.set(spotName, { rgb });
        }
      }
    });
  });
  return map;
}

function isWhiteOrReverseColor(
  cs: ColorSpace | null,
  color: number[],
  whiteKeywords: string[],
): boolean {
  if (!cs) return false;
  if (cs.isCMYK() && color.length >= 4) {
    return color[0] < 0.01 && color[1] < 0.01 && color[2] < 0.01 && color[3] < 0.01;
  }
  if (cs.isGray() && color.length >= 1) {
    return color[0] > 0.98;
  }
  if (cs.isRGB() && color.length >= 3) {
    return color[0] > 0.98 && color[1] > 0.98 && color[2] > 0.98;
  }
  const spots = parseSpotNamesFromColorSpaceName(cs.getName());
  if (spots.length === 1 && matchesAnyPlateKeyword(spots, whiteKeywords)) {
    return true;
  }
  return false;
}

export interface PageStructureAnalysis {
  issues: PreflightIssue[];
  plateRecords: Map<string, RawPlateRecord>;
}

/**
 * 1 ページ分の基本構造（塗り足し・フォント・文字サイズ・画像実効解像度・色空間・使用版）を厳密解析する。
 */
export function analyzePageStructure(
  page: PDFPage,
  geometry: PageGeometry,
  ruleConfig: PreflightRuleConfig,
  eskoInkMap: Map<string, EskoInkEntry> = new Map(),
  manualOverrides: PlateRoleOverrides = {},
): PageStructureAnalysis {
  const issues: PreflightIssue[] = [];
  const plateRecords = new Map<string, RawPlateRecord>();
  const pageNumber = geometry.pageNumber;
  const mediaRect = page.getBounds('MediaBox');
  const inspectionAreaPt = computeInspectionAreaPt(geometry, ruleConfig);

  let issueSeq = 1;
  const nextId = (prefix: string) => `p${pageNumber}-${prefix}-${issueSeq++}`;

  const recordPlate = (
    name: string,
    kind: 'process' | 'spot',
    activeLayers: string[],
    previewRgb?: [number, number, number],
  ) => {
    if (!name || name === 'None') return;
    if (name === 'All') {
      for (const proc of PROCESS_PLATES) {
        recordPlate(proc, 'process', activeLayers);
      }
      return;
    }
    mergePlateRecord(plateRecords, {
      name,
      kind,
      previewRgb,
      layerNames: activeLayers.filter(Boolean),
      usedOnPages: [pageNumber],
    });
  };

  // 1. 塗り足し（BleedBox）チェック
  if (!geometry.hasBleedBox) {
    const severity = resolveRuleSeverity(ruleConfig, 'bleedMissing');
    if (severity) {
      issues.push({
        id: nextId('bleed-missing'),
        ruleId: 'bleed-missing',
        pageNumber,
        severity,
        category: 'geometry',
        title: '塗り足し（BleedBox）が未設定です',
        detail: `ページ ${pageNumber} に BleedBox が定義されていません（仕上がりサイズ: ${geometry.trimSizeMm.width.toFixed(1)} × ${geometry.trimSizeMm.height.toFixed(1)} mm）。`,
        measuredValue: '未設定 (0.0 mm)',
        thresholdValue: `${ruleConfig.minBleedMm.toFixed(1)} mm 以上`,
        recommendation:
          'PackEdge または Illustrator で仕上がり枠（TrimBox）の外側に基準幅以上の塗り足し（BleedBox）を設定して再書き出ししてください。',
        bboxPt: geometry.trimBoxPt,
      });
    }
  } else {
    const margins = geometry.bleedMarginsMm;
    const minMargin = Math.min(margins.top, margins.right, margins.bottom, margins.left);
    const severity = resolveRuleSeverity(ruleConfig, 'bleedInsufficient');
    if (severity && minMargin + 0.05 < ruleConfig.minBleedMm) {
      issues.push({
        id: nextId('bleed-insufficient'),
        ruleId: 'bleed-insufficient',
        pageNumber,
        severity,
        category: 'geometry',
        title: '塗り足し幅が基準未満です',
        detail: `上下左右の最小塗り足し幅が ${minMargin.toFixed(1)} mm です（上 ${margins.top.toFixed(1)} / 下 ${margins.bottom.toFixed(1)} / 左 ${margins.left.toFixed(1)} / 右 ${margins.right.toFixed(1)} mm）。`,
        measuredValue: `${minMargin.toFixed(1)} mm`,
        thresholdValue: `${ruleConfig.minBleedMm.toFixed(1)} mm 以上`,
        recommendation: `断裁・見当ズレによる白縁を防ぐため、四方すべて ${ruleConfig.minBleedMm.toFixed(1)} mm 以上の塗り足しを確保してください。`,
        bboxPt: geometry.bleedBoxPt,
      });
    }
  }

  // 2. リソース辞書からフォント埋め込み状況と特色代替色を事前抽出
  const resources = page.getObject().get('Resources');
  const fontMap = collectFontEmbeddingMap(resources);
  const spotColorMap = collectSpotPreviewColors(resources);

  // 3. MuPDF Device 1 パス走査によるオブジェクト厳密解析
  const layerStack: string[] = [];
  const reportedRgbCount = { value: 0 };
  const reportedLabCount = { value: 0 };
  const reportedUnoutlinedFonts = new Set<string>();
  const MAX_COLOR_ISSUES_PER_TYPE = 30;

  const isDielineColorOrLayer = (cs: ColorSpace | null): boolean => {
    const activeLayers = layerStack.filter(Boolean);
    if (cs) {
      const spots = parseSpotNamesFromColorSpaceName(cs.getName());
      if (spots.length > 0) {
        // 3 段識別（手動上書き → Esko XMP → キーワードルール）で統一判定する
        return spots.every((spotName) => {
          const classified = classifyPlate(
            { name: spotName, kind: 'spot', layerNames: activeLayers, usedOnPages: [pageNumber] },
            eskoInkMap,
            ruleConfig.keywordRules,
            manualOverrides,
          );
          return classified.role === 'dieline';
        });
      }
    }
    if (
      activeLayers.length > 0 &&
      matchesAnyPlateKeyword(activeLayers, ruleConfig.keywordRules.dieline)
    ) {
      return true;
    }
    return false;
  };

  const inspectColorUsage = (
    cs: ColorSpace | null,
    color: number[],
    bboxPt: BoxRectPt,
    sourceLabel: string,
  ) => {
    if (!cs) return;

    const insideArea = intersectsBox(bboxPt, inspectionAreaPt);
    const isDielineObj = isDielineColorOrLayer(cs);

    const csName = cs.getName();
    if (cs.isRGB() || (cs.isIndexed() && /rgb/i.test(csName))) {
      if (insideArea && !isDielineObj) {
        const rgbSeverity = resolveRuleSeverity(ruleConfig, 'rgbColorUsed');
        if (rgbSeverity && reportedRgbCount.value < MAX_COLOR_ISSUES_PER_TYPE) {
          reportedRgbCount.value += 1;
          issues.push({
            id: nextId('rgb'),
            ruleId: 'rgb-color-used',
            pageNumber,
            severity: rgbSeverity,
            category: 'color',
            title: `RGB カラーが混在しています（${sourceLabel}）`,
            detail: `${sourceLabel}に ${cs.getName()}（RGB 系）カラースペースが使用されています。`,
            measuredValue: cs.getName(),
            thresholdValue: 'CMYK / グレースケール / 特色のみ',
            recommendation:
              '印刷時の意図しない色味変化を防ぐため、オブジェクトまたは配置画像を CMYK または指定特色へ変換してください。',
            bboxPt,
          });
        }
        recordPlate('Cyan', 'process', layerStack);
        recordPlate('Magenta', 'process', layerStack);
        recordPlate('Yellow', 'process', layerStack);
      }
      return;
    }

    if (cs.isLab()) {
      if (insideArea && !isDielineObj) {
        const labSeverity = resolveRuleSeverity(ruleConfig, 'labColorUsed');
        if (labSeverity && reportedLabCount.value < MAX_COLOR_ISSUES_PER_TYPE) {
          reportedLabCount.value += 1;
          issues.push({
            id: nextId('lab'),
            ruleId: 'lab-color-used',
            pageNumber,
            severity: labSeverity,
            category: 'color',
            title: `Lab カラーが混在しています（${sourceLabel}）`,
            detail: `${sourceLabel}に ${cs.getName()}（Lab）カラースペースが使用されています。`,
            measuredValue: cs.getName(),
            thresholdValue: 'CMYK / グレースケール / 特色のみ',
            recommendation:
              '製版 RIP での色変換誤差を避けるため、CMYK または特色へ変換してください。',
            bboxPt,
          });
        }
      }
      return;
    }

    if (cs.isCMYK()) {
      if (!insideArea) return;
      if (color.length >= 4) {
        if (color[0] > 0.001) recordPlate('Cyan', 'process', layerStack);
        if (color[1] > 0.001) recordPlate('Magenta', 'process', layerStack);
        if (color[2] > 0.001) recordPlate('Yellow', 'process', layerStack);
        if (color[3] > 0.001) recordPlate('Black', 'process', layerStack);
      } else {
        for (const p of PROCESS_PLATES) {
          recordPlate(p, 'process', layerStack);
        }
      }
      return;
    }

    if (cs.isGray()) {
      if (!insideArea) return;
      if (color.length === 0 || color[0] < 0.999) {
        recordPlate('Black', 'process', layerStack);
      }
      return;
    }

    const spotNames = parseSpotNamesFromColorSpaceName(cs.getName());
    if (spotNames.length > 0) {
      // 抜き型特色は TrimBox 外へはみ出す場合でも版一覧へ登録する
      if (!insideArea && !isDielineObj) return;
      spotNames.forEach((spotName, idx) => {
        const tint = color.length > idx ? color[idx] : 1;
        if (tint <= 0.001) return;
        if (isProcessPlateName(spotName)) {
          recordPlate(spotName, 'process', layerStack);
        } else {
          recordPlate(spotName, 'spot', layerStack, spotColorMap.get(spotName)?.rgb);
        }
      });
    }
  };

  const inspectTextObject = (
    text: Text,
    ctm: Matrix,
    cs: ColorSpace | null,
    color: number[],
    stroke: StrokeState | null,
  ) => {
    const rawBounds = text.getBounds(stroke ?? (null as unknown as StrokeState), ctm);
    const bboxPt = normalizeRect(rawBounds, mediaRect);
    // トンボ・アートボード外の版情報メモや抜き型レイヤー文字は絵柄文字チェックから除外
    if (!intersectsBox(bboxPt, inspectionAreaPt) || isDielineColorOrLayer(cs)) {
      return;
    }
    inspectColorUsage(cs, color, bboxPt, 'テキスト');

    const isReverse = isWhiteOrReverseColor(cs, color, ruleConfig.keywordRules.white);

    text.walk({
      beginSpan(font: Font, trm: Matrix) {
        const rawFontName = font.getName() || '不明なフォント';
        const cleanFontName = rawFontName.replace(/^[A-Z]{6}\+/, '');
        const embedInfo = fontMap.get(rawFontName) ?? fontMap.get(cleanFontName);
        // fontMap に存在しない場合は代替フォント置換（未埋め込み）の可能性があるため false 側へ倒す
        const embedded = embedInfo ? embedInfo.embedded : false;

        // テキスト行列と CTM を合成し、長体・平体でも最小側スケールを安全基準の実寸フォントサイズ（pt）とする
        const combined = mupdf.Matrix.concat(trm, ctm);
        const scaleX = Math.hypot(combined[0], combined[1]);
        const scaleY = Math.hypot(combined[2], combined[3]);
        const fontSizePt = Math.min(scaleX, scaleY);

        const fontSeveritySetting = resolveRuleSeverity(ruleConfig, 'fontNotOutlined');
        if (fontSeveritySetting && !reportedUnoutlinedFonts.has(cleanFontName)) {
          reportedUnoutlinedFonts.add(cleanFontName);
          issues.push({
            id: nextId('font-not-outlined'),
            ruleId: 'font-not-outlined',
            pageNumber,
            severity: embedded ? fontSeveritySetting : 'error',
            category: 'font',
            title: `未アウトライン文字が残っています（${cleanFontName}）`,
            detail: `フォント「${cleanFontName}」（埋め込み: ${embedded ? 'あり' : 'なし'}、サイズ約 ${fontSizePt.toFixed(1)} pt）がアウトライン化されていません。`,
            measuredValue: `埋め込み${embedded ? 'あり' : 'なし'}`,
            thresholdValue: 'アウトライン化済み',
            fontSizePt,
            recommendation: embedded
              ? '製版時のフォント置換・字形変化を防ぐため、文字をすべてアウトライン化してから入稿してください。'
              : 'フォントが埋め込まれておらず文字化けの危険性が高いため、必ずアウトライン化またはフォント完全埋め込みを行ってください。',
            bboxPt,
          });
        }

        if (fontSizePt > 0.1) {
          const revSeverity = resolveRuleSeverity(ruleConfig, 'reverseTextTooSmall');
          const txtSeverity = resolveRuleSeverity(ruleConfig, 'textTooSmall');
          if (isReverse && revSeverity && fontSizePt < ruleConfig.minReverseTextPt) {
            issues.push({
              id: nextId('reverse-text-small'),
              ruleId: 'reverse-text-too-small',
              pageNumber,
              severity: revSeverity,
              category: 'font',
              title: `白抜き文字サイズが基準未満です（${fontSizePt.toFixed(1)} pt）`,
              detail: `フォント「${cleanFontName}」の白抜き文字が ${fontSizePt.toFixed(1)} pt です。印刷時のインキ太りによる文字潰れリスクがあります。`,
              measuredValue: `${fontSizePt.toFixed(1)} pt`,
              thresholdValue: `${ruleConfig.minReverseTextPt.toFixed(1)} pt 以上`,
              fontSizePt,
              thresholdPt: ruleConfig.minReverseTextPt,
              recommendation: `白抜き文字は ${ruleConfig.minReverseTextPt.toFixed(1)} pt 以上へ拡大するか、背景の掛け合わせ版数を減らしてください。`,
              bboxPt,
            });
          } else if (!isReverse && txtSeverity && fontSizePt < ruleConfig.minTextPt) {
            issues.push({
              id: nextId('text-small'),
              ruleId: 'text-too-small',
              pageNumber,
              severity: txtSeverity,
              category: 'font',
              title: `文字サイズが基準未満です（${fontSizePt.toFixed(1)} pt）`,
              detail: `フォント「${cleanFontName}」の文字サイズが ${fontSizePt.toFixed(1)} pt です。かすれ・判読不良のリスクがあります。`,
              measuredValue: `${fontSizePt.toFixed(1)} pt`,
              thresholdValue: `${ruleConfig.minTextPt.toFixed(1)} pt 以上`,
              fontSizePt,
              thresholdPt: ruleConfig.minTextPt,
              recommendation: `印刷方式の基準に合わせて ${ruleConfig.minTextPt.toFixed(1)} pt 以上へサイズアップしてください。`,
              bboxPt,
            });
          }
        }
      },
    });
  };

  const device = new mupdf.Device({
    beginLayer(name) {
      // endLayer と 1:1 対応させるため空名でも必ず push する
      layerStack.push(name ?? '');
    },
    endLayer() {
      layerStack.pop();
    },
    fillPath(path, _evenOdd, ctm, colorspace, color) {
      const bounds = normalizeRect(
        path.getBounds(null as unknown as StrokeState, ctm),
        mediaRect,
      );
      inspectColorUsage(colorspace, color, bounds, '塗りオブジェクト');
    },
    strokePath(path, stroke, ctm, colorspace, color) {
      const bounds = normalizeRect(path.getBounds(stroke, ctm), mediaRect);
      inspectColorUsage(colorspace, color, bounds, '線オブジェクト');
    },
    fillText(text, ctm, colorspace, color) {
      inspectTextObject(text, ctm, colorspace, color, null);
    },
    strokeText(text, stroke, ctm, colorspace, color) {
      inspectTextObject(text, ctm, colorspace, color, stroke);
    },
    fillImage(image, ctm) {
      const bboxPt = transformUnitSquareBounds(ctm, mediaRect);
      if (!intersectsBox(bboxPt, inspectionAreaPt)) return;
      const imgW = image.getWidth();
      const imgH = image.getHeight();
      const placedWidthPt = Math.hypot(ctm[0], ctm[1]);
      const placedHeightPt = Math.hypot(ctm[2], ctm[3]);

      if (placedWidthPt > 0.1 && placedHeightPt > 0.1 && imgW > 0 && imgH > 0) {
        const dpiX = imgW / (placedWidthPt / 72);
        const dpiY = imgH / (placedHeightPt / 72);
        const effectiveDpi = Math.round(Math.min(dpiX, dpiY));

        const dpiSeverity = resolveRuleSeverity(ruleConfig, 'imageLowDpi');
        if (dpiSeverity && effectiveDpi < ruleConfig.minImageDpi) {
          issues.push({
            id: nextId('image-dpi'),
            ruleId: 'image-low-dpi',
            pageNumber,
            severity: dpiSeverity,
            category: 'image',
            title: `配置画像の実効解像度が不足しています（${effectiveDpi} dpi）`,
            detail: `画像（${imgW} × ${imgH} px）の実効解像度が ${effectiveDpi} dpi（横 ${Math.round(dpiX)} / 縦 ${Math.round(dpiY)} dpi）です。`,
            measuredValue: `${effectiveDpi} dpi`,
            thresholdValue: `${ruleConfig.minImageDpi} dpi 以上`,
            recommendation: `印刷時のジャギーやぼやけを防ぐため、配置倍率での実効解像度が ${ruleConfig.minImageDpi} dpi 以上になる高解像度画像へ差し替えてください。`,
            bboxPt,
          });
        }
      }

      const cs = image.getColorSpace();
      inspectColorUsage(cs, [], bboxPt, '配置画像');
    },
    fillImageMask(_image, ctm, colorspace, color) {
      const bboxPt = transformUnitSquareBounds(ctm, mediaRect);
      inspectColorUsage(colorspace, color, bboxPt, '画像マスク');
    },
  });

  try {
    page.run(device, mupdf.Matrix.identity);
  } finally {
    device.close();
    device.destroy();
  }

  return { issues, plateRecords };
}

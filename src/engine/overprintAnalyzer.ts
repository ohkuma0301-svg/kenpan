import { PDFObject, PDFPage } from 'mupdf';
import { computeInspectionAreaPt, intersectsBox } from './inspectionArea';
import { matchesAnyPlateKeyword } from './plateClassifier';
import { resolveRuleSeverity } from './profiles';
import {
  BoxRectPt,
  PageGeometry,
  PlateInfo,
  PlateRole,
  PreflightIssue,
  PreflightRuleConfig,
} from './types';

const MM_PER_PT = 25.4 / 72;
const MAX_ISSUES_PER_RULE = 25;

type Mat6 = [number, number, number, number, number, number];

interface ExtGStateInfo {
  strokeOverprint?: boolean;
  fillOverprint?: boolean;
  opm?: number;
}

interface ColorSpaceResourceInfo {
  kind: 'cmyk' | 'gray' | 'spot' | 'other';
  spotNames: string[];
}

interface GraphicsState {
  ctm: Mat6;
  fillOverprint: boolean;
  strokeOverprint: boolean;
  opm: number;
  fillCs: string;
  strokeCs: string;
  fillColor: number[];
  strokeColor: number[];
  lineWidthPt: number;
  fontSizePt: number;
  textRenderMode: number;
}

type Token =
  | { type: 'number'; value: number }
  | { type: 'name'; value: string }
  | { type: 'string'; value: string }
  | { type: 'array'; value: Token[] }
  | { type: 'op'; value: string };

function multiplyMat(m1: Mat6, m2: Mat6): Mat6 {
  // PDF: 新しい変換 m1 を現在の CTM m2 の前に掛ける (x' = m1 * m2)
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2,
  ];
}

function applyMat(m: Mat6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function tokenizeContentStream(src: string): Token[] {
  const tokens: Token[] = [];
  const len = src.length;
  let i = 0;

  const isWhitespace = (ch: string) =>
    ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\0';
  const isDelimiter = (ch: string) =>
    ch === '(' ||
    ch === ')' ||
    ch === '<' ||
    ch === '>' ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}' ||
    ch === '/' ||
    ch === '%';

  const readOne = (): Token | null => {
    while (i < len) {
      const ch = src[i];
      if (isWhitespace(ch)) {
        i += 1;
        continue;
      }
      if (ch === '%') {
        while (i < len && src[i] !== '\n' && src[i] !== '\r') i += 1;
        continue;
      }
      break;
    }
    if (i >= len) return null;

    const ch = src[i];

    // 括弧文字列 (...)
    if (ch === '(') {
      i += 1;
      let depth = 1;
      let out = '';
      while (i < len && depth > 0) {
        const c = src[i];
        if (c === '\\') {
          i += 1;
          if (i < len) {
            out += src[i];
            i += 1;
          }
          continue;
        }
        if (c === '(') depth += 1;
        else if (c === ')') {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            break;
          }
        }
        out += c;
        i += 1;
      }
      return { type: 'string', value: out };
    }

    // 辞書 << ... >> はスキップ、16 進文字列 <...> は文字列として読む
    if (ch === '<') {
      if (src[i + 1] === '<') {
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          if (src[i] === '<' && src[i + 1] === '<') {
            depth += 1;
            i += 2;
          } else if (src[i] === '>' && src[i + 1] === '>') {
            depth -= 1;
            i += 2;
          } else {
            i += 1;
          }
        }
        return readOne();
      }
      i += 1;
      const start = i;
      while (i < len && src[i] !== '>') i += 1;
      const val = src.slice(start, i);
      if (i < len) i += 1;
      return { type: 'string', value: val };
    }

    // 配列 [...]
    if (ch === '[') {
      i += 1;
      const items: Token[] = [];
      while (i < len) {
        while (i < len && isWhitespace(src[i])) i += 1;
        if (i >= len || src[i] === ']') {
          i += 1;
          break;
        }
        const tok = readOne();
        if (tok) items.push(tok);
      }
      return { type: 'array', value: items };
    }

    if (ch === ']' || ch === '>' || ch === ')') {
      i += 1;
      return readOne();
    }

    // 名前 /Name
    if (ch === '/') {
      i += 1;
      const start = i;
      while (i < len && !isWhitespace(src[i]) && !isDelimiter(src[i])) i += 1;
      return { type: 'name', value: src.slice(start, i) };
    }

    // 数値またはオペレータ
    const start = i;
    while (i < len && !isWhitespace(src[i]) && !isDelimiter(src[i])) i += 1;
    const raw = src.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
      return { type: 'number', value: Number(raw) };
    }
    return { type: 'op', value: raw };
  };

  while (i < len) {
    const tok = readOne();
    if (!tok) break;
    tokens.push(tok);
  }
  return tokens;
}

function readPageContentsText(pageObj: PDFObject): string {
  const contents = pageObj.get('Contents');
  if (contents.isNull()) return '';

  const chunks: string[] = [];
  if (contents.isStream()) {
    const buf = contents.readStream();
    try {
      chunks.push(buf.asString());
    } finally {
      buf.destroy();
    }
  } else if (contents.isArray()) {
    for (let i = 0; i < contents.length; i += 1) {
      const item = contents.get(i);
      if (!item.isNull() && item.isStream()) {
        const buf = item.readStream();
        try {
          chunks.push(buf.asString());
        } finally {
          buf.destroy();
        }
      }
    }
  }
  return chunks.join('\n');
}

function extractExtGStateMap(resources: PDFObject): Map<string, ExtGStateInfo> {
  const map = new Map<string, ExtGStateInfo>();
  if (resources.isNull() || !resources.isDictionary()) return map;
  const gsDict = resources.get('ExtGState');
  if (gsDict.isNull() || !gsDict.isDictionary()) return map;

  gsDict.forEach((gsObj, key) => {
    if (gsObj.isNull() || !gsObj.isDictionary()) return;
    const info: ExtGStateInfo = {};
    const opStroke = gsObj.get('OP');
    if (!opStroke.isNull() && opStroke.isBoolean()) {
      info.strokeOverprint = opStroke.asBoolean();
    }
    const opFill = gsObj.get('op');
    if (!opFill.isNull() && opFill.isBoolean()) {
      info.fillOverprint = opFill.asBoolean();
    } else if (info.strokeOverprint !== undefined) {
      // ISO 32000-1: /OP のみ指定され /op が省略された場合は /op も /OP と同値になる
      info.fillOverprint = info.strokeOverprint;
    }
    const opm = gsObj.get('OPM');
    if (!opm.isNull() && opm.isNumber()) {
      info.opm = opm.asNumber();
    }
    map.set(String(key), info);
  });
  return map;
}

function extractColorSpaceMap(resources: PDFObject): Map<string, ColorSpaceResourceInfo> {
  const map = new Map<string, ColorSpaceResourceInfo>();
  if (resources.isNull() || !resources.isDictionary()) return map;
  const csDict = resources.get('ColorSpace');
  if (csDict.isNull() || !csDict.isDictionary()) return map;

  csDict.forEach((csObj, key) => {
    if (csObj.isNull()) return;
    if (csObj.isName()) {
      const name = csObj.asName();
      const kind =
        name === 'DeviceCMYK' ? 'cmyk' : name === 'DeviceGray' ? 'gray' : 'other';
      map.set(String(key), { kind, spotNames: [] });
      return;
    }
    if (!csObj.isArray() || csObj.length < 2) return;
    const csType = csObj.get(0).asName();
    if (csType === 'Separation') {
      const spot = csObj.get(1).asName() || csObj.get(1).asString();
      map.set(String(key), { kind: 'spot', spotNames: spot ? [spot] : [] });
    } else if (csType === 'DeviceN') {
      const namesArr = csObj.get(1);
      const spotNames: string[] = [];
      if (!namesArr.isNull() && namesArr.isArray()) {
        for (let i = 0; i < namesArr.length; i += 1) {
          const n = namesArr.get(i).asName() || namesArr.get(i).asString();
          if (n) spotNames.push(n);
        }
      }
      map.set(String(key), { kind: 'spot', spotNames });
    } else if (csType === 'ICCBased') {
      const iccStream = csObj.get(1);
      const components =
        !iccStream.isNull() && iccStream.isDictionary() ? iccStream.get('N').asNumber() : 0;
      const kind = components === 4 ? 'cmyk' : components === 1 ? 'gray' : 'other';
      map.set(String(key), { kind, spotNames: [] });
    }
  });
  return map;
}

function extractOcgPropertyMap(resources: PDFObject): Map<string, string> {
  const map = new Map<string, string>();
  if (resources.isNull() || !resources.isDictionary()) return map;
  const props = resources.get('Properties');
  if (props.isNull() || !props.isDictionary()) return map;

  props.forEach((propObj, key) => {
    if (propObj.isNull() || !propObj.isDictionary()) return;
    const nameObj = propObj.get('Name');
    if (!nameObj.isNull()) {
      const name = nameObj.asString() || nameObj.asName();
      if (name) map.set(String(key), name);
    }
  });
  return map;
}

function readRawMediaBox(pageObj: PDFObject): [number, number, number, number] {
  const mb = pageObj.getInheritable('MediaBox');
  if (!mb.isNull() && mb.isArray() && mb.length >= 4) {
    return [
      mb.get(0).asNumber(),
      mb.get(1).asNumber(),
      mb.get(2).asNumber(),
      mb.get(3).asNumber(),
    ];
  }
  return [0, 0, 595, 842];
}

function resolveEffectiveColorKind(
  csName: string,
  colorSpaces: Map<string, ColorSpaceResourceInfo>,
): 'cmyk' | 'gray' | 'spot' | 'other' {
  if (csName === 'DeviceCMYK') return 'cmyk';
  if (csName === 'DeviceGray') return 'gray';
  return colorSpaces.get(csName)?.kind ?? 'other';
}

function isPureBlack100(
  csKind: 'cmyk' | 'gray' | 'spot' | 'other',
  color: number[],
): boolean {
  if (csKind === 'cmyk' && color.length >= 4) {
    return color[0] < 0.01 && color[1] < 0.01 && color[2] < 0.01 && color[3] >= 0.99;
  }
  if (csKind === 'gray' && color.length >= 1) {
    return color[0] <= 0.01;
  }
  return false;
}

function isRichBlackOrMultiPlate(
  csKind: 'cmyk' | 'gray' | 'spot' | 'other',
  color: number[],
): boolean {
  if (csKind !== 'cmyk' || color.length < 4) return false;
  const activeCount = color.filter((v) => v > 0.05).length;
  const total = color[0] + color[1] + color[2] + color[3];
  // 2 版以上の掛け合わせ、かつリッチブラック／多版重ね（合計 > 105% または K を含む 2 版以上）
  return activeCount >= 2 && (total > 1.05 || (color[3] > 0.2 && activeCount >= 2));
}

function formatCmykPercent(color: number[]): string {
  if (color.length < 4) return '';
  return `C${Math.round(color[0] * 100)} M${Math.round(color[1] * 100)} Y${Math.round(color[2] * 100)} K${Math.round(color[3] * 100)}`;
}

/**
 * 1 ページ分の抜き型・白版・スミ 100% オーバープリント・リッチブラック小文字/細線を厳密解析する。
 */
export function analyzePageOverprintAndSpecialPlates(
  page: PDFPage,
  geometry: PageGeometry,
  plates: PlateInfo[],
  ruleConfig: PreflightRuleConfig,
): PreflightIssue[] {
  const pageObj = page.getObject();
  const contentText = readPageContentsText(pageObj);
  if (!contentText) return [];

  const resources = pageObj.get('Resources');
  const extGStates = extractExtGStateMap(resources);
  const colorSpaces = extractColorSpaceMap(resources);
  const ocgProps = extractOcgPropertyMap(resources);
  const rawMedia = readRawMediaBox(pageObj);
  const inspectionAreaPt = computeInspectionAreaPt(geometry, ruleConfig);

  const roleBySpotName = new Map<string, PlateRole>();
  for (const p of plates) {
    roleBySpotName.set(p.name, p.role);
  }

  const issues: PreflightIssue[] = [];
  const counts: Record<string, number> = {};
  let seq = 1;
  const pageNumber = geometry.pageNumber;

  const pushIssue = (ruleId: PreflightIssue['ruleId'], issue: Omit<PreflightIssue, 'id'>) => {
    const count = counts[ruleId] ?? 0;
    if (count >= MAX_ISSUES_PER_RULE) return;
    counts[ruleId] = count + 1;
    issues.push({ ...issue, id: `p${pageNumber}-${ruleId}-${seq++}` });
  };

  const toRenderBox = (minX: number, minY: number, maxX: number, maxY: number): BoxRectPt => ({
    x0: minX - rawMedia[0],
    y0: rawMedia[3] - maxY,
    x1: maxX - rawMedia[0],
    y1: rawMedia[3] - minY,
  });

  const createInitialState = (): GraphicsState => ({
    ctm: [1, 0, 0, 1, 0, 0],
    fillOverprint: false,
    strokeOverprint: false,
    opm: 0,
    fillCs: 'DeviceGray',
    strokeCs: 'DeviceGray',
    fillColor: [0],
    strokeColor: [0],
    lineWidthPt: 1,
    fontSizePt: 12,
    textRenderMode: 0,
  });

  const stateStack: GraphicsState[] = [];
  let state: GraphicsState = createInitialState();
  const ocgStack: string[] = [];

  const isInsideDielineLayer = (): boolean => {
    const activeLayers = ocgStack.filter(Boolean);
    if (activeLayers.length === 0) return false;
    return matchesAnyPlateKeyword(activeLayers, ruleConfig.keywordRules.dieline);
  };

  const evaluatePaint = (
    paintKind: 'fill' | 'stroke',
    bboxPt: BoxRectPt,
    activeColorSpaces: Map<string, ColorSpaceResourceInfo>,
    context: { isText: boolean; textSizePt?: number; strokeWidthMm?: number },
  ) => {
    const csName = paintKind === 'fill' ? state.fillCs : state.strokeCs;
    const color = paintKind === 'fill' ? state.fillColor : state.strokeColor;
    const overprint = paintKind === 'fill' ? state.fillOverprint : state.strokeOverprint;

    const csRes = activeColorSpaces.get(csName);
    const isSpot = csRes?.kind === 'spot';
    const spotNames = isSpot
      ? csRes.spotNames.filter((name, idx) => {
          if (name === 'None') return false;
          const tint = color.length > idx ? color[idx] : 1;
          return tint > 0.001;
        })
      : [];
    const roles = spotNames.map((n) => roleBySpotName.get(n) ?? 'spot');
    const csKind = resolveEffectiveColorKind(csName, activeColorSpaces);

    const inDielineLayer = isInsideDielineLayer();
    const isDieline = roles.includes('dieline') || inDielineLayer;
    const isWhite = roles.includes('white');

    // 1. 抜き型（テクニカル版）専用チェック（TrimBox 外に及ぶ抜き型も含め全チェック対象）
    if (isDieline) {
      if (!isSpot) {
        const sev = resolveRuleSeverity(ruleConfig, 'dielineNotSpot');
        if (sev) {
          pushIssue('dieline-not-spot', {
            ruleId: 'dieline-not-spot',
            pageNumber,
            severity: sev,
            category: 'overprint',
            title: '抜き型（ダイライン）が特色指定になっていません',
            detail: `抜き型レイヤー内のオブジェクトがプロセスカラー（${csName}）で作成されています。印刷絵柄と混ざる恐れがあります。`,
            measuredValue: csName,
            thresholdValue: '特色（スポットカラー）指定',
            recommendation:
              '抜き型（カット・罫線）はプロセスカラーではなく専用の特色（例: Dieline / 抜き型）で作成してください。',
            bboxPt,
          });
        }
      }
      if (!overprint) {
        const sev = resolveRuleSeverity(ruleConfig, 'dielineOverprintOff');
        if (sev) {
          const plateLabel = spotNames.join(', ') || '抜き型';
          pushIssue('dieline-overprint-off', {
            ruleId: 'dieline-overprint-off',
            pageNumber,
            severity: sev,
            category: 'overprint',
            title: `抜き型（${plateLabel}）のオーバープリントが OFF です`,
            detail: `抜き型版「${plateLabel}」の${paintKind === 'stroke' ? '線' : '塗り'}にオーバープリントが設定されていません。下の絵柄が白抜きされる恐れがあります。`,
            measuredValue: 'オーバープリント OFF（ノックアウト）',
            thresholdValue: 'オーバープリント ON',
            recommendation:
              'Illustrator の属性パネルまたは PackEdge で抜き型オブジェクトの「線/塗りにオーバープリント」を ON に設定してください。',
            bboxPt,
          });
        }
      }
      // 抜き型は絵柄チェックから除外
      return;
    }

    // 2. 白版（ホワイト）ノックアウト設定不備チェック
    if (isWhite) {
      if (!overprint && intersectsBox(bboxPt, inspectionAreaPt)) {
        const sev = resolveRuleSeverity(ruleConfig, 'whiteKnockoutRisk');
        if (sev) {
          const plateLabel = spotNames.join(', ') || '白版';
          pushIssue('white-knockout-risk', {
            ruleId: 'white-knockout-risk',
            pageNumber,
            severity: sev,
            category: 'overprint',
            title: `白版（${plateLabel}）がノックアウト設定になっています`,
            detail: `白版「${plateLabel}」の${paintKind === 'stroke' ? '線' : '塗り'}がオーバープリント OFF のため、重なる絵柄版を白抜き（消失）させる危険があります。`,
            measuredValue: 'オーバープリント OFF（ノックアウト）',
            thresholdValue: 'オーバープリント ON（絵柄保持）',
            recommendation:
              '軟包装の白引き・裏刷り白版で絵柄を消さないよう、白版オブジェクトのオーバープリント設定（または PackEdge の版順・トラッピング設定）を確認してください。',
            bboxPt,
          });
        }
      }
      return;
    }

    // 以下は絵柄系チェック：検査エリア（TrimBox＋塗り足し）外は除外
    if (!intersectsBox(bboxPt, inspectionAreaPt)) return;

    // 3. スミ 100% オーバープリントチェック（DeviceCMYK では OPM=1 でないと C/M/Y=0 が下地をノックアウトする）
    const blackOpStrokeLimitMm = Math.max(0.5, ruleConfig.richBlackLineMaxMm * 2);
    const isBlackOpTarget =
      (context.isText &&
        context.textSizePt !== undefined &&
        context.textSizePt <= ruleConfig.blackOverprintMaxPt) ||
      (!context.isText &&
        paintKind === 'stroke' &&
        context.strokeWidthMm !== undefined &&
        context.strokeWidthMm <= blackOpStrokeLimitMm);

    const hasEffectiveBlackOverprint = csKind === 'cmyk' ? overprint && state.opm === 1 : overprint;

    if (isBlackOpTarget && isPureBlack100(csKind, color) && !hasEffectiveBlackOverprint) {
      const sev = resolveRuleSeverity(ruleConfig, 'blackOverprintOff');
      if (sev) {
        const opReason =
          overprint && csKind === 'cmyk' && state.opm !== 1
            ? 'OP=ON ですが OPM=0 のため実質ノックアウト'
            : 'スミ 100% / OP OFF';
        pushIssue('black-overprint-off', {
          ruleId: 'black-overprint-off',
          pageNumber,
          severity: sev,
          category: 'overprint',
          title: `スミ 100% ${context.isText ? '文字' : '細線'}のオーバープリントが未有効です`,
          detail: context.isText
            ? `スミ 100% の文字（約 ${context.textSizePt?.toFixed(1)} pt）がノックアウト状態です（${opReason}）。見当ズレ時に白縁が出る恐れがあります。`
            : `スミ 100% の細線（約 ${context.strokeWidthMm?.toFixed(2)} mm）がノックアウト状態です（${opReason}）。`,
          measuredValue: opReason,
          thresholdValue: 'オーバープリント ON (OPM=1)',
          fontSizePt: context.isText ? context.textSizePt : undefined,
          recommendation:
            '文字・細線の見当ズレによる白縁を防ぐため、スミ 100% オブジェクトにオーバープリント（非ゼロ OPM=1）を設定してください。',
          bboxPt,
        });
      }
    }

    // 4. 極小文字・細線のリッチブラック／4 色掛け合わせチェック
    const isRichBlackTarget =
      (context.isText &&
        context.textSizePt !== undefined &&
        context.textSizePt <= ruleConfig.richBlackTextMaxPt) ||
      (!context.isText &&
        paintKind === 'stroke' &&
        context.strokeWidthMm !== undefined &&
        context.strokeWidthMm <= ruleConfig.richBlackLineMaxMm);

    if (isRichBlackTarget && isRichBlackOrMultiPlate(csKind, color)) {
      const sev = resolveRuleSeverity(ruleConfig, 'richBlackSmallObject');
      if (sev) {
        const cmykText = formatCmykPercent(color);
        pushIssue('rich-black-small-object', {
          ruleId: 'rich-black-small-object',
          pageNumber,
          severity: sev,
          category: 'overprint',
          title: `${context.isText ? '極小文字' : '細線'}にリッチブラック／複数版掛け合わせが使用されています`,
          detail: context.isText
            ? `サイズ約 ${context.textSizePt?.toFixed(1)} pt の文字に複数版掛け合わせ（${cmykText}）が使用されています。わずかな見当ズレで文字がにじみ判読不能になるリスクがあります。`
            : `線幅約 ${context.strokeWidthMm?.toFixed(2)} mm の細線に複数版掛け合わせ（${cmykText}）が使用されています。`,
          measuredValue: cmykText,
          thresholdValue: context.isText
            ? `${ruleConfig.richBlackTextMaxPt.toFixed(1)} pt 以下は単色スミ推奨`
            : `${ruleConfig.richBlackLineMaxMm.toFixed(2)} mm 以下は単色推奨`,
          fontSizePt: context.isText ? context.textSizePt : undefined,
          recommendation:
            '小さい文字や細線はリッチブラックを避け、スミ（K100%）単色または単一特色に変更してください。',
          bboxPt,
        });
      }
    }
  };

  const visitedForms = new Set<number>();

  const runContentStream = (
    streamText: string,
    activeResources: PDFObject,
    activeExtGStates: Map<string, ExtGStateInfo>,
    activeColorSpaces: Map<string, ColorSpaceResourceInfo>,
    activeOcgProps: Map<string, string>,
  ) => {
    let pathPoints: Array<[number, number]> = [];
    let inText = false;
    let textMatrix: Mat6 = [1, 0, 0, 1, 0, 0];
    let textLineMatrix: Mat6 = [1, 0, 0, 1, 0, 0];

    const tokens = tokenizeContentStream(streamText);
    const operands: Token[] = [];

    const getNumbers = (count: number): number[] => {
      const slice = operands.slice(-count);
      return slice.map((t) => (t.type === 'number' ? t.value : 0));
    };

    const computePathBoxPt = (): BoxRectPt | null => {
      if (pathPoints.length === 0) return null;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [px, py] of pathPoints) {
        const [tx, ty] = applyMat(state.ctm, px, py);
        if (tx < minX) minX = tx;
        if (ty < minY) minY = ty;
        if (tx > maxX) maxX = tx;
        if (ty > maxY) maxY = ty;
      }
      if (!Number.isFinite(minX)) return null;
      return toRenderBox(minX, minY, maxX, maxY);
    };

    const computeStrokeWidthMm = (): number => {
      const scaleX = Math.hypot(state.ctm[0], state.ctm[1]);
      const scaleY = Math.hypot(state.ctm[2], state.ctm[3]);
      const avgScale = (scaleX + scaleY) / 2;
      return state.lineWidthPt * avgScale * MM_PER_PT;
    };

    for (const tok of tokens) {
      if (tok.type !== 'op') {
        operands.push(tok);
        continue;
      }

      const op = tok.value;

      switch (op) {
        case 'q':
          stateStack.push({
            ...state,
            ctm: [...state.ctm] as Mat6,
            fillColor: [...state.fillColor],
            strokeColor: [...state.strokeColor],
          });
          break;
        case 'Q': {
          const popped = stateStack.pop();
          if (popped) state = popped;
          break;
        }
        case 'cm': {
          if (operands.length >= 6) {
            const [a, b, c, d, e, f] = getNumbers(6);
            state.ctm = multiplyMat([a, b, c, d, e, f], state.ctm);
          }
          break;
        }
        case 'gs': {
          const nameTok = operands[operands.length - 1];
          if (nameTok?.type === 'name') {
            const gs = activeExtGStates.get(nameTok.value);
            if (gs) {
              if (gs.strokeOverprint !== undefined) state.strokeOverprint = gs.strokeOverprint;
              if (gs.fillOverprint !== undefined) state.fillOverprint = gs.fillOverprint;
              if (gs.opm !== undefined) state.opm = gs.opm;
            }
          }
          break;
        }
        case 'Do': {
          const xobjName = operands[operands.length - 1];
          if (
            xobjName?.type === 'name' &&
            !activeResources.isNull() &&
            activeResources.isDictionary()
          ) {
            const xobjs = activeResources.get('XObject');
            if (!xobjs.isNull() && xobjs.isDictionary()) {
              const xobj = xobjs.get(xobjName.value);
              if (
                !xobj.isNull() &&
                xobj.isStream() &&
                xobj.get('Subtype').asName() === 'Form'
              ) {
                const objNum = xobj.isIndirect() ? xobj.asIndirect() : -1;
                if (objNum <= 0 || !visitedForms.has(objNum)) {
                  if (objNum > 0) visitedForms.add(objNum);
                  const savedState: GraphicsState = {
                    ...state,
                    ctm: [...state.ctm] as Mat6,
                    fillColor: [...state.fillColor],
                    strokeColor: [...state.strokeColor],
                  };
                  const matObj = xobj.get('Matrix');
                  if (!matObj.isNull() && matObj.isArray() && matObj.length >= 6) {
                    const fm: Mat6 = [
                      matObj.get(0).asNumber(),
                      matObj.get(1).asNumber(),
                      matObj.get(2).asNumber(),
                      matObj.get(3).asNumber(),
                      matObj.get(4).asNumber(),
                      matObj.get(5).asNumber(),
                    ];
                    state.ctm = multiplyMat(fm, state.ctm);
                  }
                  const formRes = xobj.get('Resources');
                  const nextRes = !formRes.isNull() && formRes.isDictionary() ? formRes : activeResources;
                  const buf = xobj.readStream();
                  let formText = '';
                  try {
                    formText = buf.asString();
                  } finally {
                    buf.destroy();
                  }
                  runContentStream(
                    formText,
                    nextRes,
                    nextRes === activeResources ? activeExtGStates : extractExtGStateMap(nextRes),
                    nextRes === activeResources ? activeColorSpaces : extractColorSpaceMap(nextRes),
                    nextRes === activeResources ? activeOcgProps : extractOcgPropertyMap(nextRes),
                  );
                  state = savedState;
                  if (objNum > 0) visitedForms.delete(objNum);
                }
              }
            }
          }
          break;
        }
        case 'BDC': {
          const tag = operands[operands.length - 2];
          const prop = operands[operands.length - 1];
          if (tag?.type === 'name' && tag.value === 'OC' && prop?.type === 'name') {
            ocgStack.push(activeOcgProps.get(prop.value) ?? prop.value);
          } else {
            ocgStack.push('');
          }
          break;
        }
        case 'BMC':
          ocgStack.push('');
          break;
        case 'EMC':
          ocgStack.pop();
          break;
        case 'w': {
          const [w] = getNumbers(1);
          state.lineWidthPt = Math.max(0, w);
          break;
        }
        case 'Tr': {
          const [mode] = getNumbers(1);
          state.textRenderMode = Math.round(mode);
          break;
        }
        case 'cs': {
          const n = operands[operands.length - 1];
          if (n?.type === 'name') state.fillCs = n.value;
          break;
        }
        case 'CS': {
          const n = operands[operands.length - 1];
          if (n?.type === 'name') state.strokeCs = n.value;
          break;
        }
        case 'k':
          state.fillCs = 'DeviceCMYK';
          state.fillColor = getNumbers(4);
          break;
        case 'K':
          state.strokeCs = 'DeviceCMYK';
          state.strokeColor = getNumbers(4);
          break;
        case 'g':
          state.fillCs = 'DeviceGray';
          state.fillColor = getNumbers(1);
          break;
        case 'G':
          state.strokeCs = 'DeviceGray';
          state.strokeColor = getNumbers(1);
          break;
        case 'rg':
          state.fillCs = 'DeviceRGB';
          state.fillColor = getNumbers(3);
          break;
        case 'RG':
          state.strokeCs = 'DeviceRGB';
          state.strokeColor = getNumbers(3);
          break;
        case 'sc':
        case 'scn':
          state.fillColor = operands
            .filter((o): o is { type: 'number'; value: number } => o.type === 'number')
            .map((o) => o.value);
          break;
        case 'SC':
        case 'SCN':
          state.strokeColor = operands
            .filter((o): o is { type: 'number'; value: number } => o.type === 'number')
            .map((o) => o.value);
          break;
        case 'm':
        case 'l': {
          if (operands.length >= 2) {
            const [x, y] = getNumbers(2);
            pathPoints.push([x, y]);
          }
          break;
        }
        case 'c': {
          if (operands.length >= 6) {
            const [x1, y1, x2, y2, x3, y3] = getNumbers(6);
            pathPoints.push([x1, y1], [x2, y2], [x3, y3]);
          }
          break;
        }
        case 'v':
        case 'y': {
          if (operands.length >= 4) {
            const [x1, y1, x2, y2] = getNumbers(4);
            pathPoints.push([x1, y1], [x2, y2]);
          }
          break;
        }
        case 're': {
          if (operands.length >= 4) {
            const [x, y, w, h] = getNumbers(4);
            pathPoints.push([x, y], [x + w, y], [x, y + h], [x + w, y + h]);
          }
          break;
        }
        case 'f':
        case 'F':
        case 'f*': {
          const box = computePathBoxPt();
          if (box) evaluatePaint('fill', box, activeColorSpaces, { isText: false });
          pathPoints = [];
          break;
        }
        case 'S':
        case 's': {
          const box = computePathBoxPt();
          if (box) {
            evaluatePaint('stroke', box, activeColorSpaces, {
              isText: false,
              strokeWidthMm: computeStrokeWidthMm(),
            });
          }
          pathPoints = [];
          break;
        }
        case 'B':
        case 'B*':
        case 'b':
        case 'b*': {
          const box = computePathBoxPt();
          if (box) {
            evaluatePaint('fill', box, activeColorSpaces, { isText: false });
            evaluatePaint('stroke', box, activeColorSpaces, {
              isText: false,
              strokeWidthMm: computeStrokeWidthMm(),
            });
          }
          pathPoints = [];
          break;
        }
        case 'n':
          pathPoints = [];
          break;
        case 'BT':
          inText = true;
          textMatrix = [1, 0, 0, 1, 0, 0];
          textLineMatrix = [1, 0, 0, 1, 0, 0];
          break;
        case 'ET':
          inText = false;
          break;
        case 'Tf': {
          const sizeTok = operands[operands.length - 1];
          if (sizeTok?.type === 'number') {
            state.fontSizePt = Math.abs(sizeTok.value);
          }
          break;
        }
        case 'Tm': {
          if (operands.length >= 6) {
            const [a, b, c, d, e, f] = getNumbers(6);
            textMatrix = [a, b, c, d, e, f];
            textLineMatrix = [a, b, c, d, e, f];
          }
          break;
        }
        case 'Td':
        case 'TD': {
          if (operands.length >= 2) {
            const [tx, ty] = getNumbers(2);
            textLineMatrix = multiplyMat([1, 0, 0, 1, tx, ty], textLineMatrix);
            textMatrix = [...textLineMatrix] as Mat6;
          }
          break;
        }
        case 'Tj':
        case 'TJ':
        case "'":
        case '"': {
          // Tr=3 (不可視テキスト) や Tr=7 (クリップのみ) はスキップ
          if (inText && state.textRenderMode !== 3 && state.textRenderMode !== 7) {
            const combined = multiplyMat(textMatrix, state.ctm);
            const scaleX = Math.hypot(combined[0], combined[1]);
            const scaleY = Math.hypot(combined[2], combined[3]);
            const effectiveSizePt = state.fontSizePt * Math.min(scaleX, scaleY);
            const [tx, ty] = [combined[4], combined[5]];
            const estWidth = Math.max(effectiveSizePt * 2, 16);
            const box = toRenderBox(tx, ty, tx + estWidth, ty + Math.max(effectiveSizePt, 4));
            const paintKind =
              state.textRenderMode === 1 || state.textRenderMode === 5 ? 'stroke' : 'fill';
            evaluatePaint(paintKind, box, activeColorSpaces, {
              isText: true,
              textSizePt: effectiveSizePt,
            });
          }
          break;
        }
        default:
          break;
      }

      operands.length = 0;
    }
  };

  runContentStream(contentText, resources, extGStates, colorSpaces, ocgProps);

  return issues;
}

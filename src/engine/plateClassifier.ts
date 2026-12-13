import { EskoInkEntry } from './eskoXmp';
import {
  DEFAULT_PLATE_KEYWORD_RULES,
  PlateClassificationSource,
  PlateInfo,
  PlateKeywordRules,
  PlateRole,
  PlateRoleOverrides,
} from './types';

export const PROCESS_PLATES = ['Cyan', 'Magenta', 'Yellow', 'Black'] as const;
export type ProcessPlateName = (typeof PROCESS_PLATES)[number];

export const PROCESS_PREVIEW_RGB: Record<ProcessPlateName, [number, number, number]> = {
  Cyan: [0, 160, 233],
  Magenta: [228, 0, 127],
  Yellow: [255, 241, 0],
  Black: [35, 24, 21],
};

export function makePlateId(name: string, kind: 'process' | 'spot'): string {
  return kind === 'process' ? name : `spot:${name}`;
}

export function isProcessPlateName(name: string): name is ProcessPlateName {
  return (PROCESS_PLATES as readonly string[]).includes(name);
}

/**
 * CMYK (0..1) を簡易プレビュー用 RGB (0..255) へ変換する。
 */
export function cmykToPreviewRgb(c: number, m: number, y: number, k: number): [number, number, number] {
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const cc = clamp01(c);
  const mm = clamp01(m);
  const yy = clamp01(y);
  const kk = clamp01(k);
  const r = Math.round(255 * (1 - cc) * (1 - kk));
  const g = Math.round(255 * (1 - mm) * (1 - kk));
  const b = Math.round(255 * (1 - yy) * (1 - kk));
  return [r, g, b];
}

/**
 * MuPDF の colorspace.getName() から Separation / DeviceN のインキ名配列を抽出する。
 * 例:
 * - "Separation(DeviceCMYK,PANTONE 485 C)" -> ["PANTONE 485 C"]
 * - "DeviceN(2,DeviceCMYK,Cyan,White)" -> ["Cyan", "White"]
 */
export function parseSpotNamesFromColorSpaceName(csName: string): string[] {
  if (csName.startsWith('Separation(') && csName.endsWith(')')) {
    const inner = csName.slice('Separation('.length, -1);
    const firstComma = inner.indexOf(',');
    if (firstComma >= 0) {
      const spot = inner.slice(firstComma + 1).trim();
      return spot ? [spot] : [];
    }
    return [];
  }

  if (csName.startsWith('DeviceN(') && csName.endsWith(')')) {
    const inner = csName.slice('DeviceN('.length, -1);
    const parts = inner.split(',');
    // DeviceN(count, altCsName, ink1, ink2, ...)
    if (parts.length >= 3) {
      return parts
        .slice(2)
        .map((p) => p.trim())
        .filter(Boolean);
    }
  }

  return [];
}

function matchesAnyKeyword(candidates: string[], keywords: string[]): boolean {
  const normalizedCandidates = candidates.map((c) => c.toLowerCase());
  return keywords.some((kw) => {
    const k = kw.trim().toLowerCase();
    if (!k) return false;
    return normalizedCandidates.some((target) => target.includes(k));
  });
}

function classifyFromEskoType(
  name: string,
  eskoType: string,
  keywordRules: PlateKeywordRules,
): PlateRole | null {
  const t = eskoType.toLowerCase();
  if (t === 'technical' || t === 'structural' || t === 'cad' || t === 'die') {
    return 'dieline';
  }
  if (t === 'varnish' || t === 'lacquer' || t === 'coating') {
    return 'varnish';
  }
  if (t === 'opaque') {
    // 印刷実務の PackEdge では opaque=白版（OpaqueWhite 等）が一般的。明示的に他色でない限り white 扱い
    if (matchesAnyKeyword([name], keywordRules.white) || !/black|gold|silver|metallic/i.test(name)) {
      return 'white';
    }
    return 'spot';
  }
  if (t === 'process') {
    return 'process';
  }
  if (t === 'pantone' || t === 'normal' || t === 'spot' || t === 'designer') {
    return 'spot';
  }
  return null;
}

export interface RawPlateRecord {
  name: string;
  kind: 'process' | 'spot';
  previewRgb?: [number, number, number];
  layerNames: string[];
  usedOnPages: number[];
}

/**
 * 特殊版の 3 段識別パイプライン:
 * 1. 手動上書き（manualOverrides）
 * 2. PackEdge Esko XMP（egInk:type）
 * 3. 特色名・レイヤー名のキーワードルール
 * 4. デフォルト（process / spot）
 */
export function classifyPlate(
  raw: RawPlateRecord,
  eskoInkMap: Map<string, EskoInkEntry>,
  keywordRules: PlateKeywordRules = DEFAULT_PLATE_KEYWORD_RULES,
  manualOverrides: PlateRoleOverrides = {},
): PlateInfo {
  const id = makePlateId(raw.name, raw.kind);
  const eskoEntry = eskoInkMap.get(raw.name.toLowerCase());

  const defaultRgb: [number, number, number] =
    raw.kind === 'process' && isProcessPlateName(raw.name)
      ? PROCESS_PREVIEW_RGB[raw.name]
      : eskoEntry?.rgb ?? raw.previewRgb ?? [120, 130, 145];

  const manualRole = manualOverrides[id] ?? manualOverrides[raw.name];
  if (manualRole) {
    return {
      id,
      name: raw.name,
      kind: raw.kind,
      role: manualRole,
      classificationSource: 'manual',
      previewRgb: defaultRgb,
      eskoInkType: eskoEntry?.type,
      layerNames: raw.layerNames,
      usedOnPages: raw.usedOnPages,
    };
  }

  if (eskoEntry) {
    const eskoRole = classifyFromEskoType(raw.name, eskoEntry.type, keywordRules);
    if (eskoRole) {
      return {
        id,
        name: raw.name,
        kind: raw.kind,
        role: eskoRole,
        classificationSource: 'esko-xmp',
        previewRgb: defaultRgb,
        eskoInkType: eskoEntry.type,
        layerNames: raw.layerNames,
        usedOnPages: raw.usedOnPages,
      };
    }
  }

  if (raw.kind === 'process') {
    return {
      id,
      name: raw.name,
      kind: 'process',
      role: 'process',
      classificationSource: 'process-default',
      previewRgb: defaultRgb,
      eskoInkType: eskoEntry?.type,
      layerNames: raw.layerNames,
      usedOnPages: raw.usedOnPages,
    };
  }

  const candidates = [raw.name, ...raw.layerNames];
  let role: PlateRole = 'spot';
  let classificationSource: PlateClassificationSource = 'spot-default';

  if (matchesAnyKeyword(candidates, keywordRules.dieline)) {
    role = 'dieline';
    classificationSource = 'keyword-rule';
  } else if (matchesAnyKeyword(candidates, keywordRules.white)) {
    role = 'white';
    classificationSource = 'keyword-rule';
  } else if (matchesAnyKeyword(candidates, keywordRules.varnish)) {
    role = 'varnish';
    classificationSource = 'keyword-rule';
  }

  return {
    id,
    name: raw.name,
    kind: raw.kind,
    role,
    classificationSource,
    previewRgb: role === 'white' ? [245, 247, 250] : defaultRgb,
    eskoInkType: eskoEntry?.type,
    layerNames: raw.layerNames,
    usedOnPages: raw.usedOnPages,
  };
}

/**
 * 既存の PlateInfo 一覧へ手動役割上書きを再適用する。
 */
export function applyPlateRoleOverrides(
  plates: PlateInfo[],
  eskoInks: EskoInkEntry[],
  keywordRules: PlateKeywordRules,
  manualOverrides: PlateRoleOverrides,
): PlateInfo[] {
  const eskoMap = new Map<string, EskoInkEntry>();
  for (const ink of eskoInks) {
    eskoMap.set(ink.name.toLowerCase(), ink);
  }
  return plates.map((plate) =>
    classifyPlate(
      {
        name: plate.name,
        kind: plate.kind,
        previewRgb: plate.previewRgb,
        layerNames: plate.layerNames,
        usedOnPages: plate.usedOnPages,
      },
      eskoMap,
      keywordRules,
      manualOverrides,
    ),
  );
}

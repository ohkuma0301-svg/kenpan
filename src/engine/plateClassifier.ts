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

/** 印刷対象版（抜き型・テクニカル版を除く）かどうか */
export function isPrintablePlateRole(role: PlateRole): boolean {
  return role !== 'dieline';
}

/** 絵柄版（総インキ量 TAC 計算対象: プロセス + 絵柄特色）かどうか */
export function isArtworkPlateRole(role: PlateRole): boolean {
  return role === 'process' || role === 'spot';
}

/** 絵柄の上/下に独立層として存在する特殊版（白版・ニス・抜き型）かどうか */
export function isSpecialLayerPlateRole(role: PlateRole): boolean {
  return role === 'white' || role === 'varnish' || role === 'dieline';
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
    if (parts.length >= 3) {
      return parts
        .slice(2)
        .map((p) => p.trim())
        .filter(Boolean);
    }
  }

  return [];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * キーワード一致判定:
 * - ASCII 英数字のみのキーワード（die / cut / coat / white 等）は単語境界・記号区切り・CamelCase 境界で判定し、
 *   "Biscuit" に "cut" が誤一致する等の誤分類を防ぐ。
 * - 日本語を含むキーワードは部分一致で判定する。
 */
export function matchesAnyPlateKeyword(candidates: string[], keywords: string[]): boolean {
  return keywords.some((rawKw) => {
    const kw = rawKw.trim();
    if (!kw) return false;

    const isAsciiWord = /^[a-zA-Z0-9]+$/.test(kw);
    if (isAsciiWord) {
      // 区切り文字・キャメルケースを空白化してトークン境界を明確にする
      const tokenRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(kw.toLowerCase())}(?:$|[^a-z0-9])`);
      return candidates.some((candidate) => {
        const spaced = candidate
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
          .toLowerCase();
        return tokenRe.test(spaced);
      });
    }

    const lowerKw = kw.toLowerCase();
    return candidates.some((candidate) => candidate.toLowerCase().includes(lowerKw));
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
    if (matchesAnyPlateKeyword([name], keywordRules.white) || !/black|gold|silver|metallic/i.test(name)) {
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

export function mergePlateRecord(
  target: Map<string, RawPlateRecord>,
  incoming: RawPlateRecord,
): void {
  const key = makePlateId(incoming.name, incoming.kind);
  const existing = target.get(key);
  if (existing) {
    for (const p of incoming.usedOnPages) {
      if (!existing.usedOnPages.includes(p)) existing.usedOnPages.push(p);
    }
    for (const l of incoming.layerNames) {
      if (!existing.layerNames.includes(l)) existing.layerNames.push(l);
    }
    if (!existing.previewRgb && incoming.previewRgb) {
      existing.previewRgb = incoming.previewRgb;
    }
  } else {
    target.set(key, {
      ...incoming,
      layerNames: [...incoming.layerNames],
      usedOnPages: [...incoming.usedOnPages],
    });
  }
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
      previewRgb: manualRole === 'white' ? [245, 247, 250] : defaultRgb,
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
        previewRgb: eskoRole === 'white' ? [245, 247, 250] : defaultRgb,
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

  if (matchesAnyPlateKeyword(candidates, keywordRules.dieline)) {
    role = 'dieline';
    classificationSource = 'keyword-rule';
  } else if (matchesAnyPlateKeyword(candidates, keywordRules.white)) {
    role = 'white';
    classificationSource = 'keyword-rule';
  } else if (matchesAnyPlateKeyword(candidates, keywordRules.varnish)) {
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

import {
  CheckProfile,
  DEFAULT_PLATE_KEYWORD_RULES,
  DEFAULT_RULE_CONFIG,
  DEFAULT_RULE_SEVERITIES,
  IssueSeverity,
  PreflightRuleConfig,
  PrintMethod,
  ProfileImportResult,
  RuleSeverityMap,
  RuleSeveritySetting,
} from './types';

export const PROFILE_EXPORT_SCHEMA_VERSION = 1;

export const PRINT_METHOD_LABELS: Record<PrintMethod, string> = {
  gravure: 'グラビア印刷',
  'flexo-film': 'フレキソ（軟包装・ラベル）',
  'flexo-corrugated': 'フレキソ（段ボール）',
  offset: 'オフセット印刷',
};

export function cloneRuleConfig(rules: PreflightRuleConfig): PreflightRuleConfig {
  return {
    ...rules,
    severities: { ...rules.severities },
    keywordRules: {
      white: [...rules.keywordRules.white],
      dieline: [...rules.keywordRules.dieline],
      varnish: [...rules.keywordRules.varnish],
    },
  };
}

export function mergeRuleConfig(partial?: Partial<PreflightRuleConfig>): PreflightRuleConfig {
  if (!partial) return cloneRuleConfig(DEFAULT_RULE_CONFIG);
  return {
    ...DEFAULT_RULE_CONFIG,
    ...partial,
    severities: {
      ...DEFAULT_RULE_SEVERITIES,
      ...(partial.severities ?? {}),
    },
    keywordRules: {
      white: [...(partial.keywordRules?.white ?? DEFAULT_PLATE_KEYWORD_RULES.white)],
      dieline: [...(partial.keywordRules?.dieline ?? DEFAULT_PLATE_KEYWORD_RULES.dieline)],
      varnish: [...(partial.keywordRules?.varnish ?? DEFAULT_PLATE_KEYWORD_RULES.varnish)],
    },
  };
}

export function resolveRuleSeverity(
  ruleConfig: PreflightRuleConfig,
  key: keyof RuleSeverityMap,
): IssueSeverity | null {
  const setting = ruleConfig.severities[key];
  if (setting === 'off') return null;
  return setting;
}

function makeBuiltInProfile(
  id: string,
  name: string,
  description: string,
  printMethod: PrintMethod,
  ruleOverrides: Partial<PreflightRuleConfig>,
): CheckProfile {
  return {
    id,
    name,
    description,
    printMethod,
    isBuiltIn: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    rules: mergeRuleConfig(ruleOverrides),
  };
}

export const BUILT_IN_PROFILES: readonly CheckProfile[] = [
  makeBuiltInProfile(
    'preset-gravure-film',
    'グラビア（軟包装フィルム標準）',
    '軟包装フィルム向けグラビア印刷の標準基準。白版ノックアウト・見当ズレ・総インキ量 280% を重視。',
    'gravure',
    {
      minBleedMm: 2.0,
      minImageDpi: 300,
      minTextPt: 5.5,
      minReverseTextPt: 6.5,
      minLineWidthMm: 0.15,
      minReverseLineWidthMm: 0.25,
      minHighlightDotPercent: 4,
      maxShadowDotPercent: 95,
      maxTacPercent: 280,
      maxPlateCount: 9,
      richBlackTextMaxPt: 10.0,
      richBlackLineMaxMm: 0.3,
      severities: {
        ...DEFAULT_RULE_SEVERITIES,
        whiteKnockoutRisk: 'error',
        blackOverprintOff: 'warning',
      },
    },
  ),
  makeBuiltInProfile(
    'preset-flexo-film',
    'フレキソ（軟包装・ラベル標準）',
    '軟包装フィルム・シールラベル向けフレキソ印刷基準。ハイライト網点飛び・0% 落ち・総インキ量 260% を重視。',
    'flexo-film',
    {
      minBleedMm: 2.0,
      minImageDpi: 250,
      minTextPt: 6.0,
      minReverseTextPt: 7.5,
      minLineWidthMm: 0.18,
      minReverseLineWidthMm: 0.3,
      minHighlightDotPercent: 3,
      maxShadowDotPercent: 95,
      maxTacPercent: 260,
      maxPlateCount: 8,
      richBlackTextMaxPt: 10.0,
      richBlackLineMaxMm: 0.35,
      severities: {
        ...DEFAULT_RULE_SEVERITIES,
        whiteKnockoutRisk: 'error',
        highlightDotTooLow: 'error',
        gradientHardEdge: 'error',
      },
    },
  ),
  makeBuiltInProfile(
    'preset-flexo-corrugated',
    'フレキソ（段ボール標準）',
    '段ボール向けフレキソ印刷基準。太めの最小線幅・大きめ文字・5mm 塗り足し・見当ズレ対策を重視。',
    'flexo-corrugated',
    {
      minBleedMm: 5.0,
      minImageDpi: 150,
      minTextPt: 10.0,
      minReverseTextPt: 12.0,
      minLineWidthMm: 0.5,
      minReverseLineWidthMm: 0.8,
      minHighlightDotPercent: 5,
      maxShadowDotPercent: 90,
      maxTacPercent: 220,
      maxPlateCount: 4,
      richBlackTextMaxPt: 14.0,
      richBlackLineMaxMm: 0.8,
      severities: {
        ...DEFAULT_RULE_SEVERITIES,
        highlightDotTooLow: 'error',
        gradientHardEdge: 'error',
      },
    },
  ),
  makeBuiltInProfile(
    'preset-offset-carton',
    'オフセット（紙器・パッケージ標準）',
    '紙器・化粧箱向けオフセット印刷の標準基準。塗り足し 3mm・スミ 100% オーバープリント・総インキ量 300% を基準化。',
    'offset',
    {
      minBleedMm: 3.0,
      minImageDpi: 300,
      minTextPt: 4.5,
      minReverseTextPt: 5.5,
      minLineWidthMm: 0.08,
      minReverseLineWidthMm: 0.18,
      minHighlightDotPercent: 2,
      maxShadowDotPercent: 97,
      maxTacPercent: 300,
      maxPlateCount: 6,
      richBlackTextMaxPt: 9.0,
      richBlackLineMaxMm: 0.25,
      severities: {
        ...DEFAULT_RULE_SEVERITIES,
        blackOverprintOff: 'error',
      },
    },
  ),
];

export function createProfileId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `custom-${crypto.randomUUID()}`;
  }
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function duplicateProfile(source: CheckProfile, newName?: string): CheckProfile {
  return {
    id: createProfileId(),
    name: newName?.trim() || `${source.name}（コピー）`,
    description: source.description,
    printMethod: source.printMethod,
    isBuiltIn: false,
    updatedAt: new Date().toISOString(),
    rules: cloneRuleConfig(source.rules),
  };
}

interface ProfileExportPayload {
  schemaVersion: number;
  exportedAt: string;
  profiles: Array<Omit<CheckProfile, 'isBuiltIn'>>;
}

export function exportProfilesToJson(profiles: CheckProfile[]): string {
  const payload: ProfileExportPayload = {
    schemaVersion: PROFILE_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    profiles: profiles.map(({ isBuiltIn: _unused, ...rest }) => ({
      ...rest,
      rules: cloneRuleConfig(rest.rules),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

const VALID_PRINT_METHODS = new Set<PrintMethod>([
  'gravure',
  'flexo-film',
  'flexo-corrugated',
  'offset',
]);
const VALID_SEVERITIES = new Set<RuleSeveritySetting>(['error', 'warning', 'off']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNumberInRange(
  value: unknown,
  label: string,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`「${label}」の値が不正です（${min}〜${max} の数値を指定してください）。`);
  }
  return value;
}

function validateStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error(`「${label}」は文字列配列で指定してください。`);
  }
  return value.map((v) => v.trim()).filter(Boolean);
}

export function validateRuleConfig(raw: unknown): PreflightRuleConfig {
  if (!isPlainObject(raw)) {
    throw new Error('プロファイルの rules 定義が不正です。');
  }
  const obj = raw;
  const merged = cloneRuleConfig(DEFAULT_RULE_CONFIG);

  const numericSpecs: Array<[keyof PreflightRuleConfig, string, number, number]> = [
    ['minBleedMm', '最小塗り足し幅', 0, 50],
    ['minImageDpi', '最小画像解像度', 30, 2400],
    ['minTextPt', '最小文字サイズ', 1, 100],
    ['minReverseTextPt', '白抜き最小文字サイズ', 1, 100],
    ['minLineWidthMm', '最小線幅', 0.01, 20],
    ['minReverseLineWidthMm', '白抜き最小線幅', 0.01, 20],
    ['minHighlightDotPercent', '最小網点下限', 0, 50],
    ['maxShadowDotPercent', '最大網点上限', 50, 100],
    ['maxTacPercent', '総インキ量上限', 100, 500],
    ['maxPlateCount', '最大版数', 1, 32],
    ['richBlackTextMaxPt', 'リッチブラック対象文字サイズ', 1, 72],
    ['richBlackLineMaxMm', 'リッチブラック対象線幅', 0.01, 20],
    ['blackOverprintMaxPt', 'スミ OP 対象文字サイズ', 1, 144],
    ['minJanMagnification', 'JAN/EAN 最小倍率', 0.5, 2.0],
    ['minQrSizeMm', 'QR コード最小サイズ', 3, 100],
  ];

  for (const [key, label, min, max] of numericSpecs) {
    if (obj[key] !== undefined) {
      (merged as unknown as Record<string, unknown>)[key] = assertNumberInRange(
        obj[key],
        label,
        min,
        max,
      );
    }
  }

  if (obj.severities !== undefined) {
    if (!isPlainObject(obj.severities)) {
      throw new Error('重要度設定（severities）の形式が不正です。');
    }
    const sevObj = obj.severities;
    for (const key of Object.keys(DEFAULT_RULE_SEVERITIES) as Array<keyof RuleSeverityMap>) {
      if (sevObj[key] !== undefined) {
        if (!VALID_SEVERITIES.has(sevObj[key] as RuleSeveritySetting)) {
          throw new Error(`重要度設定「${key}」には error / warning / off のいずれかを指定してください。`);
        }
        merged.severities[key] = sevObj[key] as RuleSeveritySetting;
      }
    }
  }

  if (obj.keywordRules !== undefined) {
    if (!isPlainObject(obj.keywordRules)) {
      throw new Error('特殊版キーワード設定（keywordRules）の形式が不正です。');
    }
    const kwObj = obj.keywordRules;
    if (kwObj.white !== undefined) {
      merged.keywordRules.white = validateStringArray(kwObj.white, '白版キーワード');
    }
    if (kwObj.dieline !== undefined) {
      merged.keywordRules.dieline = validateStringArray(kwObj.dieline, '抜き型キーワード');
    }
    if (kwObj.varnish !== undefined) {
      merged.keywordRules.varnish = validateStringArray(kwObj.varnish, 'ニスキーワード');
    }
  }

  return merged;
}

function resolveUniqueProfileName(desiredName: string, usedNames: Set<string>): string {
  if (!usedNames.has(desiredName)) {
    usedNames.add(desiredName);
    return desiredName;
  }
  let candidate = `${desiredName}（インポート）`;
  let counter = 2;
  while (usedNames.has(candidate)) {
    candidate = `${desiredName}（インポート ${counter}）`;
    counter += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

/**
 * バージョン付き JSON からプロファイルをスキーマ検証しつつ読み込む。
 * 同名衝突時は安全にリネームして取り込む。
 */
export function parseProfilesFromJson(
  jsonText: string,
  existingProfiles: readonly CheckProfile[],
): ProfileImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('JSON の構文が不正なため読み込めませんでした。ファイル内容をご確認ください。');
  }

  if (!isPlainObject(raw)) {
    throw new Error('プロファイル JSON のルート構造が不正です。');
  }

  const root = raw;
  if (root.schemaVersion !== PROFILE_EXPORT_SCHEMA_VERSION) {
    throw new Error(
      `対応していないスキーマバージョンです（取得: ${String(root.schemaVersion)}、対応: ${PROFILE_EXPORT_SCHEMA_VERSION}）。`,
    );
  }

  if (!Array.isArray(root.profiles) || root.profiles.length === 0) {
    throw new Error('インポート可能なプロファイルが含まれていません。');
  }

  const usedNames = new Set(existingProfiles.map((p) => p.name));
  const imported: CheckProfile[] = [];
  const renamed: Array<{ original: string; renamed: string }> = [];

  for (const item of root.profiles) {
    if (!isPlainObject(item)) {
      throw new Error('プロファイル配列内に不正な要素が含まれています。');
    }
    const rec = item;
    if (typeof rec.name !== 'string' || !rec.name.trim()) {
      throw new Error('プロファイル名が空の項目が含まれています。');
    }
    if (!VALID_PRINT_METHODS.has(rec.printMethod as PrintMethod)) {
      throw new Error(`プロファイル「${rec.name}」の印刷方式（printMethod）が不正です。`);
    }

    const rules = validateRuleConfig(rec.rules);
    const originalName = rec.name.trim();
    const uniqueName = resolveUniqueProfileName(originalName, usedNames);
    if (uniqueName !== originalName) {
      renamed.push({ original: originalName, renamed: uniqueName });
    }

    imported.push({
      id: createProfileId(),
      name: uniqueName,
      description: typeof rec.description === 'string' ? rec.description : '',
      printMethod: rec.printMethod as PrintMethod,
      isBuiltIn: false,
      updatedAt: new Date().toISOString(),
      rules,
    });
  }

  return { imported, renamed };
}

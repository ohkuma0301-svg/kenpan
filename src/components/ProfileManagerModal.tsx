import { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Lock,
  Save,
  Sliders,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  PRINT_METHOD_LABELS,
  cloneRuleConfig,
  duplicateProfile,
  exportProfilesToJson,
  parseProfilesFromJson,
  validateRuleConfig,
} from '../engine/profiles';
import {
  CheckProfile,
  PrintMethod,
  RuleSeverityMap,
  RuleSeveritySetting,
} from '../engine/types';

interface ProfileManagerModalProps {
  profiles: CheckProfile[];
  activeProfileId: string;
  onClose: () => void;
  onSaveCustomProfile: (profile: CheckProfile, applyImmediately?: boolean) => Promise<void>;
  onDeleteCustomProfile: (profileId: string) => Promise<void>;
  onImportCustomProfiles: (profiles: CheckProfile[]) => Promise<void>;
  onSelectActiveProfile: (profileId: string) => void;
}

const SEVERITY_ITEMS: Array<{ key: keyof RuleSeverityMap; label: string }> = [
  { key: 'bleedMissing', label: 'BleedBox 未設定' },
  { key: 'bleedInsufficient', label: '塗り足し幅不足' },
  { key: 'fontNotOutlined', label: '未アウトライン文字（埋込あり）' },
  { key: 'textTooSmall', label: '最小文字サイズ未満' },
  { key: 'reverseTextTooSmall', label: '白抜き最小文字サイズ未満' },
  { key: 'imageLowDpi', label: '配置画像の解像度不足' },
  { key: 'rgbColorUsed', label: 'RGB カラー混在' },
  { key: 'labColorUsed', label: 'Lab カラー混在' },
  { key: 'plateCountExceeded', label: '印刷版数の上限超過' },
  { key: 'dielineNotSpot', label: '抜き型の非特色指定' },
  { key: 'dielineOverprintOff', label: '抜き型のオーバープリント未設定' },
  { key: 'whiteKnockoutRisk', label: '白版のノックアウト設定不備' },
  { key: 'blackOverprintOff', label: 'スミ 100% オーバープリント未設定' },
  { key: 'richBlackSmallObject', label: '極小文字・細線のリッチブラック' },
  { key: 'hairlineStroke', label: '最小線幅未満（ヘアライン・細線）' },
  { key: 'tacExceeded', label: '総インキ量 (TAC) 超過' },
  { key: 'highlightDotTooLow', label: 'ハイライト網点飛びリスク' },
  { key: 'gradientHardEdge', label: 'グラデーション 0% 落ち（ハードエッジ）' },
  { key: 'shadowDotTooHigh', label: 'シャドウ網点潰れリスク' },
  { key: 'barcodeCheckDigit', label: 'バーコード チェックディジット不正' },
  { key: 'barcodeMultiPlate', label: 'バーコード 複数版掛け合わせ' },
  { key: 'barcodeSize', label: 'バーコード 倍率・最小サイズ未満' },
  { key: 'barcodeQuietZone', label: 'バーコード クワイエットゾーン不足' },
];

function parseKeywordList(input: string): string[] {
  return input
    .split(/[,、\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ProfileManagerModal({
  profiles,
  activeProfileId,
  onClose,
  onSaveCustomProfile,
  onDeleteCustomProfile,
  onImportCustomProfiles,
  onSelectActiveProfile,
}: ProfileManagerModalProps) {
  const initialSelected = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
  const [selectedId, setSelectedId] = useState(initialSelected.id);
  const [draft, setDraft] = useState<CheckProfile>({
    ...initialSelected,
    rules: cloneRuleConfig(initialSelected.rules),
  });
  const [whiteKwText, setWhiteKwText] = useState(initialSelected.rules.keywordRules.white.join(', '));
  const [dielineKwText, setDielineKwText] = useState(
    initialSelected.rules.keywordRules.dieline.join(', '),
  );
  const [varnishKwText, setVarnishKwText] = useState(
    initialSelected.rules.keywordRules.varnish.join(', '),
  );
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectProfile = (profile: CheckProfile) => {
    setSelectedId(profile.id);
    setDraft({
      ...profile,
      rules: cloneRuleConfig(profile.rules),
    });
    setWhiteKwText(profile.rules.keywordRules.white.join(', '));
    setDielineKwText(profile.rules.keywordRules.dieline.join(', '));
    setVarnishKwText(profile.rules.keywordRules.varnish.join(', '));
    setNotice(null);
  };

  const handleDuplicate = async () => {
    const copied = duplicateProfile(draft);
    await onSaveCustomProfile(copied);
    selectProfile(copied);
    setNotice({
      type: 'success',
      text: `「${copied.name}」をカスタムプロファイルとして複製しました。`,
    });
  };

  const handleSave = async () => {
    if (draft.isBuiltIn) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setNotice({ type: 'error', text: 'プロファイル名を入力してください。' });
      return;
    }

    try {
      const validatedRules = validateRuleConfig({
        ...draft.rules,
        keywordRules: {
          white: parseKeywordList(whiteKwText),
          dieline: parseKeywordList(dielineKwText),
          varnish: parseKeywordList(varnishKwText),
        },
      });
      const toSave: CheckProfile = {
        ...draft,
        name: trimmedName,
        rules: validatedRules,
      };
      await onSaveCustomProfile(toSave, true);
      setNotice({
        type: 'success',
        text: `「${toSave.name}」を保存し、現在のチェックプロファイルとして適用しました。`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : '入力値に誤りがあるため保存できませんでした。',
      });
    }
  };

  const handleDelete = async () => {
    if (draft.isBuiltIn) return;
    await onDeleteCustomProfile(draft.id);
    const fallback = profiles.find((p) => p.id !== draft.id) ?? profiles[0];
    if (fallback) {
      selectProfile(fallback);
    }
    setNotice({ type: 'success', text: `「${draft.name}」を削除しました。` });
  };

  const handleExportCustom = () => {
    const customOnly = profiles.filter((p) => !p.isBuiltIn);
    const targets = customOnly.length > 0 ? customOnly : [draft];
    const json = exportProfilesToJson(targets);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kenpan-profiles-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice({
      type: 'success',
      text: `${targets.length} 件のプロファイルを JSON エクスポートしました。`,
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const { imported, renamed } = parseProfilesFromJson(text, profiles);
      await onImportCustomProfiles(imported);
      selectProfile(imported[0]);
      const renameNote =
        renamed.length > 0
          ? `（同名衝突のため ${renamed.map((r) => `「${r.original}」→「${r.renamed}」`).join('、')} へリネーム）`
          : '';
      setNotice({
        type: 'success',
        text: `${imported.length} 件のプロファイルをインポートしました${renameNote}。`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'JSON のインポートに失敗しました。',
      });
    }
  };

  const updateNumericRule = (key: keyof CheckProfile['rules'], value: string) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    setDraft((prev) => ({
      ...prev,
      rules: {
        ...prev.rules,
        [key]: num,
      },
    }));
  };

  const updateSeverity = (key: keyof RuleSeverityMap, value: RuleSeveritySetting) => {
    setDraft((prev) => ({
      ...prev,
      rules: {
        ...prev.rules,
        severities: {
          ...prev.rules.severities,
          [key]: value,
        },
      },
    }));
  };

  const readOnly = draft.isBuiltIn;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs">
      <div className="flex h-[86vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* ヘッダー */}
        <div className="flex h-13 shrink-0 items-center justify-between border-b border-slate-800 px-5">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              チェックプロファイル管理（標準プリセット・カスタム設定・JSON 共有）
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
            aria-label="閉じる"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 本体 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* 左側プロファイル一覧 */}
          <div className="flex w-72 shrink-0 flex-col border-r border-slate-800 bg-slate-950/60">
            <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
              {profiles.map((p) => {
                const isSelected = p.id === selectedId;
                const isActive = p.id === activeProfileId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectProfile(p)}
                    className={`w-full cursor-pointer rounded-lg border p-2.5 text-left transition ${
                      isSelected
                        ? 'border-sky-500 bg-sky-500/15'
                        : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-medium text-slate-100">{p.name}</span>
                      {p.isBuiltIn ? (
                        <Lock className="h-3 w-3 shrink-0 text-slate-400" />
                      ) : (
                        <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-sky-300">
                          カスタム
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                      <span>{PRINT_METHOD_LABELS[p.printMethod]}</span>
                      {isActive && <span className="font-semibold text-emerald-400">適用中</span>}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5 border-t border-slate-800 p-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
              >
                <Upload className="h-3.5 w-3.5 text-sky-400" />
                <span>JSON インポート</span>
              </button>
              <button
                type="button"
                onClick={handleExportCustom}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
              >
                <Download className="h-3.5 w-3.5 text-emerald-400" />
                <span>JSON エクスポート</span>
              </button>
            </div>
          </div>

          {/* 右側エディタ */}
          <div className="flex flex-1 flex-col overflow-hidden">
            {notice && (
              <div
                className={`mx-5 mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                  notice.type === 'error'
                    ? 'border-rose-500/40 bg-rose-950/60 text-rose-200'
                    : 'border-emerald-500/40 bg-emerald-950/50 text-emerald-200'
                }`}
              >
                {notice.type === 'error' ? (
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                )}
                <span>{notice.text}</span>
              </div>
            )}

            <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
              {readOnly && (
                <div className="flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-950/30 px-3.5 py-2.5 text-amber-200">
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>標準プリセットは読み取り専用です。基準を変更する場合は複製してカスタムプロファイルを作成してください。</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleDuplicate}
                    className="ml-3 inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>複製して編集</span>
                  </button>
                </div>
              )}

              {/* 基本情報 */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-300">プロファイル名</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={draft.name}
                    onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 disabled:opacity-60"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-slate-300">印刷方式</span>
                  <select
                    disabled={readOnly}
                    value={draft.printMethod}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, printMethod: e.target.value as PrintMethod }))
                    }
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 disabled:opacity-60"
                  >
                    {(Object.keys(PRINT_METHOD_LABELS) as PrintMethod[]).map((method) => (
                      <option key={method} value={method}>
                        {PRINT_METHOD_LABELS[method]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 md:col-span-2">
                  <span className="text-[11px] font-medium text-slate-300">説明メモ</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={draft.description}
                    onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))}
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 disabled:opacity-60"
                  />
                </label>
              </div>

              {/* 閾値設定 */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-200">数値基準（閾値）</h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {(
                    [
                      ['minBleedMm', '最小塗り足し (mm)', 0.5],
                      ['minImageDpi', '最小画像解像度 (dpi)', 10],
                      ['minTextPt', '最小文字サイズ (pt)', 0.5],
                      ['minReverseTextPt', '白抜き最小文字 (pt)', 0.5],
                      ['minLineWidthMm', '最小線幅 (mm)', 0.01],
                      ['minReverseLineWidthMm', '白抜き最小線幅 (mm)', 0.01],
                      ['minHighlightDotPercent', '最小網点下限 (%)', 1],
                      ['maxShadowDotPercent', '最大網点上限 (%)', 1],
                      ['maxTacPercent', '総インキ量上限 (%)', 10],
                      ['maxPlateCount', '印刷版数上限 (版)', 1],
                      ['richBlackTextMaxPt', 'リッチブラック文字上限 (pt)', 0.5],
                      ['richBlackLineMaxMm', 'リッチブラック線幅上限 (mm)', 0.05],
                      ['blackOverprintMaxPt', 'スミ OP 対象文字上限 (pt)', 0.5],
                      ['minJanMagnification', 'JAN/EAN 最小倍率 (倍)', 0.05],
                      ['minQrSizeMm', 'QR コード最小サイズ (mm)', 1],
                    ] as const
                  ).map(([key, label, step]) => (
                    <label key={key} className="space-y-1">
                      <span className="block text-[11px] text-slate-400">{label}</span>
                      <input
                        type="number"
                        step={step}
                        disabled={readOnly}
                        value={draft.rules[key]}
                        onChange={(e) => updateNumericRule(key, e.target.value)}
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-slate-100 disabled:opacity-60"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* 重要度設定 */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-200">
                  項目ごとの判定レベル（NG / 警告 / OFF）
                </h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {SEVERITY_ITEMS.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between rounded-md border border-slate-800 bg-slate-950/70 px-2.5 py-1.5"
                    >
                      <span className="text-[11px] text-slate-300">{item.label}</span>
                      <select
                        disabled={readOnly}
                        value={draft.rules.severities[item.key]}
                        onChange={(e) =>
                          updateSeverity(item.key, e.target.value as RuleSeveritySetting)
                        }
                        className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-100 disabled:opacity-60"
                      >
                        <option value="error">NG</option>
                        <option value="warning">警告</option>
                        <option value="off">OFF</option>
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* 特殊版キーワード */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-200">
                  特殊版自動識別のキーワード（カンマ区切り）
                </h3>
                <div className="space-y-2.5">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">白版（White）キーワード</span>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={whiteKwText}
                      onChange={(e) => setWhiteKwText(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 disabled:opacity-60"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">抜き型（Dieline）キーワード</span>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={dielineKwText}
                      onChange={(e) => setDielineKwText(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 disabled:opacity-60"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">ニス（Varnish）キーワード</span>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={varnishKwText}
                      onChange={(e) => setVarnishKwText(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 disabled:opacity-60"
                    />
                  </label>
                </div>
              </div>
            </div>

            {/* フッターアクション */}
            <div className="flex h-14 shrink-0 items-center justify-between border-t border-slate-800 bg-slate-950/60 px-5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDuplicate}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>複製</span>
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={handleDelete}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-900/60"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>削除</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onSelectActiveProfile(draft.id);
                    onClose();
                  }}
                  className="cursor-pointer rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  このプロファイルを適用
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={handleSave}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>保存して適用</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

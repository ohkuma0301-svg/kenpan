import { Eye, EyeOff, Layers, Sparkles } from 'lucide-react';
import { PlateInfo, PlateRole, WhiteDisplayMode } from '../engine/types';

interface SeparationPanelProps {
  plates: PlateInfo[];
  visiblePlateIds: ReadonlySet<string>;
  whiteDisplayMode: WhiteDisplayMode;
  onTogglePlate: (plateId: string) => void;
  onSetAllVisible: () => void;
  onSetArtworkOnly: () => void;
  onChangePlateRole: (plateId: string, role: PlateRole) => void;
  onChangeWhiteDisplayMode: (mode: WhiteDisplayMode) => void;
}

const ROLE_OPTIONS: Array<{ value: PlateRole; label: string }> = [
  { value: 'process', label: '絵柄プロセス' },
  { value: 'spot', label: '絵柄特色' },
  { value: 'white', label: '白版' },
  { value: 'varnish', label: 'ニス' },
  { value: 'dieline', label: '抜き型・対象外' },
];

const SOURCE_BADGES: Record<PlateInfo['classificationSource'], { label: string; style: string }> = {
  'esko-xmp': { label: 'XMP', style: 'bg-violet-500/20 text-violet-300' },
  'keyword-rule': { label: '自動', style: 'bg-sky-500/20 text-sky-300' },
  manual: { label: '手動', style: 'bg-amber-500/20 text-amber-300' },
  'process-default': { label: 'CMYK', style: 'bg-slate-700 text-slate-300' },
  'spot-default': { label: '特色', style: 'bg-slate-700 text-slate-300' },
};

const WHITE_MODES: Array<{ value: WhiteDisplayMode; label: string }> = [
  { value: 'normal', label: '通常' },
  { value: 'checker', label: 'チェッカー' },
  { value: 'magenta', label: 'マゼンタ' },
  { value: 'cyan', label: 'シアン' },
  { value: 'lime', label: 'ライム' },
];

export function SeparationPanel({
  plates,
  visiblePlateIds,
  whiteDisplayMode,
  onTogglePlate,
  onSetAllVisible,
  onSetArtworkOnly,
  onChangePlateRole,
  onChangeWhiteDisplayMode,
}: SeparationPanelProps) {
  const hasWhitePlate = plates.some((p) => p.role === 'white');

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
          <Layers className="h-3.5 w-3.5 text-sky-400" />
          <span>分版パネル ({plates.length})</span>
        </div>

        {plates.length > 0 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onSetAllVisible}
              className="cursor-pointer rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:bg-slate-700"
            >
              全版
            </button>
            <button
              type="button"
              onClick={onSetArtworkOnly}
              className="cursor-pointer rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:bg-slate-700"
              title="抜き型・ニスを非表示にして絵柄と白版のみ表示"
            >
              絵柄のみ
            </button>
          </div>
        )}
      </div>

      {plates.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-3 text-[11px] leading-relaxed text-slate-500">
          ファイルを読み込むと、使用されている CMYK・特色・白版・抜き型の一覧と分版 ON/OFF コントロールが表示されます。
        </div>
      ) : (
        <div className="space-y-2">
          {/* 白版可視化モード */}
          {hasWhitePlate && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
              <div className="mb-1.5 flex items-center gap-1 text-[11px] font-medium text-slate-300">
                <Sparkles className="h-3 w-3 text-pink-400" />
                <span>白版の強調表示</span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {WHITE_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => onChangeWhiteDisplayMode(m.value)}
                    className={`cursor-pointer rounded border px-1.5 py-1 text-[10px] font-medium transition ${
                      whiteDisplayMode === m.value
                        ? 'border-pink-400 bg-pink-500/20 text-pink-200'
                        : 'border-slate-700 bg-slate-800/80 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 版一覧 */}
          <div className="space-y-1.5">
            {plates.map((plate) => {
              const isVisible = visiblePlateIds.has(plate.id);
              const badge = SOURCE_BADGES[plate.classificationSource];
              const swatchColor = `rgb(${plate.previewRgb[0]}, ${plate.previewRgb[1]}, ${plate.previewRgb[2]})`;

              return (
                <div
                  key={plate.id}
                  className={`rounded-lg border p-2 text-xs transition ${
                    isVisible
                      ? 'border-slate-800 bg-slate-950/80'
                      : 'border-slate-800/60 bg-slate-950/30 opacity-60'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onTogglePlate(plate.id)}
                      className="cursor-pointer rounded p-0.5 text-slate-300 transition hover:bg-slate-800 hover:text-white"
                      title={isVisible ? 'この版を非表示にする' : 'この版を表示する'}
                      aria-label={`${plate.name} の表示切替`}
                    >
                      {isVisible ? (
                        <Eye className="h-3.5 w-3.5 text-sky-400" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5 text-slate-500" />
                      )}
                    </button>

                    <span
                      className="h-3 w-3 shrink-0 rounded-sm ring-1 ring-slate-600"
                      style={{ backgroundColor: swatchColor }}
                    />

                    <span
                      className="min-w-0 flex-1 truncate font-medium text-slate-200"
                      title={plate.name}
                    >
                      {plate.name}
                    </span>

                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${badge.style}`}
                      title={`分類根拠: ${badge.label}${plate.eskoInkType ? ` (${plate.eskoInkType})` : ''}`}
                    >
                      {badge.label}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-2 pl-6">
                    <span className="text-[10px] text-slate-500">役割</span>
                    <select
                      value={plate.role}
                      onChange={(e) => onChangePlateRole(plate.id, e.target.value as PlateRole)}
                      aria-label={`${plate.name} の役割`}
                      className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 focus:border-sky-500 focus:outline-none"
                    >
                      {ROLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

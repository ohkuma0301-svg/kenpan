import { useRef } from 'react';
import { FileUp, History, Layers, ShieldCheck, Sliders, Trash2, Type } from 'lucide-react';
import { CheckProfile, DocumentInspectionResult } from '../engine/types';
import { TextUnitMode } from './RightInspector';

interface HeaderBarProps {
  document: DocumentInspectionResult | null;
  profiles: CheckProfile[];
  activeProfileId: string;
  historyCount: number;
  hasSessionData: boolean;
  isLoading: boolean;
  textUnitMode: TextUnitMode;
  onSelectProfile: (profileId: string) => void;
  onOpenProfileManager: () => void;
  onOpenHistory: () => void;
  onToggleTextUnitMode: () => void;
  onSelectFiles: (files: File[]) => void;
  onClearAllData: () => void;
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

export function HeaderBar({
  document,
  profiles,
  activeProfileId,
  historyCount,
  hasSessionData,
  isLoading,
  textUnitMode,
  onSelectProfile,
  onOpenProfileManager,
  onOpenHistory,
  onToggleTextUnitMode,
  onSelectFiles,
  onClearAllData,
}: HeaderBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) {
      onSelectFiles(files);
    }
    e.target.value = '';
  };

  const builtIns = profiles.filter((p) => p.isBuiltIn);
  const customs = profiles.filter((p) => !p.isBuiltIn);

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-4">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-slate-100">Kenpan</h1>
            <p className="hidden text-[11px] text-slate-400 md:block">
              パッケージ印刷適性チェック
            </p>
          </div>
        </div>

        <div className="h-6 w-px bg-slate-800" />

        {/* プロファイル選択 + 管理モーダル起動 */}
        <div className="flex items-center gap-1.5">
          <select
            value={activeProfileId}
            disabled={isLoading}
            onChange={(e) => onSelectProfile(e.target.value)}
            aria-label="チェックプロファイルを選択"
            className="max-w-[230px] rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:border-sky-500 focus:outline-none disabled:opacity-50"
          >
            <optgroup label="標準プリセット">
              {builtIns.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            {customs.length > 0 && (
              <optgroup label="カスタムプロファイル">
                {customs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <button
            type="button"
            disabled={isLoading}
            onClick={onOpenProfileManager}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            title="プロファイル設定・複製・JSON 共有を開く"
          >
            <Sliders className="h-3.5 w-3.5 text-sky-400" />
            <span className="hidden sm:inline">基準設定</span>
          </button>
        </div>

        <div
          className="hidden items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 2xl:flex"
          title="すべての解析はブラウザ内の WebAssembly で完結し、データは外部サーバーへ一切送信されません"
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>外部送信なし</span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {document && (
          <div className="hidden items-center gap-2 rounded-md border border-slate-700/80 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200 xl:flex">
            <span className="max-w-[170px] truncate font-medium" title={document.fileName}>
              {document.fileName}
            </span>
            <span className="text-slate-500">|</span>
            <span className="text-slate-400">{formatFileSize(document.fileSizeBytes)}</span>
          </div>
        )}

        <button
          type="button"
          onClick={onToggleTextUnitMode}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
          title="文字サイズ表示単位（pt / Q［級］併記）を切り替えます"
        >
          <Type className="h-3.5 w-3.5 text-sky-400" />
          <span>{textUnitMode === 'pt-q' ? 'pt + Q' : 'pt'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenHistory}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
          title="これまでの軽量検版サマリー履歴（IndexedDB）を確認します"
        >
          <History className="h-3.5 w-3.5 text-sky-400" />
          <span className="hidden sm:inline">履歴</span>
          {historyCount > 0 && (
            <span className="rounded bg-slate-700 px-1 font-mono text-[10px] text-slate-200">
              {historyCount}
            </span>
          )}
        </button>

        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.ai,.grs"
          onChange={handleFileChange}
          className="hidden"
          aria-label="検版するファイルを選択（複数可）"
        />

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500"
          title="PDF / PDF 互換 .ai ファイルを選択（複数同時選択で連続キュー投入）"
        >
          <FileUp className="h-3.5 w-3.5" />
          <span>ファイルを開く</span>
        </button>

        {hasSessionData && (
          <button
            type="button"
            disabled={isLoading}
            onClick={onClearAllData}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/50 hover:bg-rose-950/50 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-50"
            title="読み込んだ元ファイル・キュー・プレビュー画像をメモリから即時削除します"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">データ即時削除</span>
          </button>
        )}
      </div>
    </header>
  );
}

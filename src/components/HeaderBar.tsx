import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FileCode2,
  FileDown,
  FileSpreadsheet,
  FileText,
  FileUp,
  History,
  Layers,
  Loader2,
  ShieldCheck,
  Sliders,
  Trash2,
  Type,
} from 'lucide-react';
import { CheckProfile, DocumentInspectionResult } from '../engine/types';
import { formatFileSize } from '../storage/sessionQueue';
import { TextUnitMode } from './RightInspector';

interface HeaderBarProps {
  document: DocumentInspectionResult | null;
  profiles: CheckProfile[];
  activeProfileId: string;
  historyCount: number;
  hasSessionData: boolean;
  isLoading: boolean;
  isExportingPdf: boolean;
  textUnitMode: TextUnitMode;
  onSelectProfile: (profileId: string) => void;
  onOpenProfileManager: () => void;
  onOpenHistory: () => void;
  onToggleTextUnitMode: () => void;
  onExportPdf: () => void;
  onExportCsv: () => void;
  onExportJson: () => void;
  onSelectFiles: (files: File[]) => void;
  onClearAllData: () => void;
}

export function HeaderBar({
  document,
  profiles,
  activeProfileId,
  historyCount,
  hasSessionData,
  isLoading,
  isExportingPdf,
  textUnitMode,
  onSelectProfile,
  onOpenProfileManager,
  onOpenHistory,
  onToggleTextUnitMode,
  onExportPdf,
  onExportCsv,
  onExportJson,
  onSelectFiles,
  onClearAllData,
}: HeaderBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const exportTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);

  // ローディング開始・PDF 生成開始・ドキュメント破棄時はメニューを強制クローズする
  useEffect(() => {
    if (isLoading || isExportingPdf || !document) {
      setIsExportMenuOpen(false);
    }
  }, [isLoading, isExportingPdf, document]);

  useEffect(() => {
    if (!isExportMenuOpen) return;
    menuItemRefs.current[0]?.focus();

    const handleClickOutside = (e: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setIsExportMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsExportMenuOpen(false);
        exportTriggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isExportMenuOpen]);

  const handleExportMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = menuItemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const currentIdx = items.indexOf(window.document.activeElement as HTMLButtonElement);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIdx + 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      setIsExportMenuOpen(false);
    }
  };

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

        {document && (
          <div ref={exportMenuRef} className="relative">
            <button
              ref={exportTriggerRef}
              id="report-export-trigger"
              type="button"
              disabled={isLoading || isExportingPdf}
              onClick={() => setIsExportMenuOpen((open) => !open)}
              aria-label="レポート出力メニュー"
              aria-haspopup="menu"
              aria-expanded={isExportMenuOpen}
              aria-controls="report-export-menu"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-600/20 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-600/30 disabled:cursor-not-allowed disabled:opacity-50"
              title="検版レポート（ビジュアル PDF / CSV / JSON）をブラウザ内でローカル生成してダウンロード"
            >
              {isExportingPdf ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-300" />
              ) : (
                <FileDown className="h-3.5 w-3.5 text-emerald-300" />
              )}
              <span className="hidden sm:inline">
                {isExportingPdf ? 'PDF生成中...' : 'レポート出力'}
              </span>
              <ChevronDown className="h-3 w-3 text-emerald-300/80" />
            </button>

            {isExportMenuOpen && !isLoading && !isExportingPdf && (
              <div
                id="report-export-menu"
                role="menu"
                aria-labelledby="report-export-trigger"
                onKeyDown={handleExportMenuKeyDown}
                className="absolute right-0 z-40 mt-1.5 w-64 max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border border-slate-700 bg-slate-900 py-1 text-xs shadow-2xl"
              >
                <button
                  ref={(el) => {
                    menuItemRefs.current[0] = el;
                  }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsExportMenuOpen(false);
                    onExportPdf();
                  }}
                  className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2 text-left transition hover:bg-slate-800 focus-visible:bg-slate-800 focus-visible:outline-none"
                >
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <div>
                    <div className="font-medium text-slate-100">PDF レポート（ビジュアル）</div>
                    <div className="text-[10px] text-slate-400">
                      全ページマーカー画像・版一覧・詳細ガイド（日本語埋込）
                    </div>
                  </div>
                </button>

                <button
                  ref={(el) => {
                    menuItemRefs.current[1] = el;
                  }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsExportMenuOpen(false);
                    onExportCsv();
                  }}
                  className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2 text-left transition hover:bg-slate-800 focus-visible:bg-slate-800 focus-visible:outline-none"
                >
                  <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <div>
                    <div className="font-medium text-slate-100">CSV 出力（Excel 向け）</div>
                    <div className="text-[10px] text-slate-400">
                      UTF-8 BOM 付き・全ページ指摘一覧（文字化け対策済）
                    </div>
                  </div>
                </button>

                <button
                  ref={(el) => {
                    menuItemRefs.current[2] = el;
                  }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsExportMenuOpen(false);
                    onExportJson();
                  }}
                  className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2 text-left transition hover:bg-slate-800 focus-visible:bg-slate-800 focus-visible:outline-none"
                >
                  <FileCode2 className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                  <div>
                    <div className="font-medium text-slate-100">JSON 出力（構造化データ）</div>
                    <div className="text-[10px] text-slate-400">
                      メタデータ・版分類・指摘・バーコード・TAC/網点サマリー
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>
        )}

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

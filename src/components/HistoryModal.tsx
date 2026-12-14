import { AlertCircle, AlertTriangle, CheckCircle2, History, ShieldCheck, Trash2, X } from 'lucide-react';
import { InspectionHistoryEntry } from '../engine/types';

interface HistoryModalProps {
  entries: InspectionHistoryEntry[];
  onClose: () => void;
  onDeleteEntry: (id: string) => Promise<void>;
  onClearAll: () => Promise<void>;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ja-JP', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function HistoryModal({
  entries,
  onClose,
  onDeleteEntry,
  onClearAll,
}: HistoryModalProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs">
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              検版履歴（軽量サマリー・最大 100 件）
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {entries.length > 0 && (
              <button
                type="button"
                onClick={() => void onClearAll()}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 transition hover:border-rose-500/50 hover:bg-rose-950/50 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>履歴を全削除</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              aria-label="閉じる"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 border-b border-slate-800 bg-emerald-950/25 px-5 py-2 text-[11px] text-emerald-200/90">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>
            機密保護のため、元ファイルデータ・プレビュー画像・分版データは永続保存されません。ファイル名・日時・判定件数サマリーのみブラウザ内（IndexedDB）に記録されます。
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {entries.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-8 text-center text-xs text-slate-400">
              検版履歴はまだありません。ファイルを検査するとサマリーが自動記録されます。
            </div>
          ) : (
            <div className="space-y-2">
              {entries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    {entry.status === 'ng' ? (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    ) : entry.status === 'warning' ? (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-semibold text-slate-100">
                          {entry.fileName}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          ({formatSize(entry.fileSizeBytes)} / {entry.pageCount}P)
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                        <span className="font-mono">{formatDateTime(entry.inspectedAt)}</span>
                        <span>•</span>
                        <span>{entry.profileName}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-300">
                      NG {entry.errorCount}
                    </span>
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                      警告 {entry.warningCount}
                    </span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                      OK {entry.okCount}
                    </span>
                    <button
                      type="button"
                      onClick={() => void onDeleteEntry(entry.id)}
                      className="cursor-pointer rounded p-1 text-slate-500 transition hover:bg-slate-800 hover:text-rose-300"
                      title="この履歴を削除"
                      aria-label={`${entry.fileName} の履歴を削除`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

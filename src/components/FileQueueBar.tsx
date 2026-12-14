import { AlertCircle, AlertTriangle, CheckCircle2, Clock, Loader2, X } from 'lucide-react';
import { FileQueueItem } from '../storage/sessionQueue';

interface FileQueueBarProps {
  items: FileQueueItem[];
  activeQueueId: string | null;
  isBusy: boolean;
  onSelectQueueItem: (id: string) => void;
  onRemoveQueueItem: (id: string) => void;
}

export function FileQueueBar({
  items,
  activeQueueId,
  isBusy,
  onSelectQueueItem,
  onRemoveQueueItem,
}: FileQueueBarProps) {
  if (items.length === 0) return null;

  const doneCount = items.filter((i) => i.status === 'done').length;

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs">
      <div className="shrink-0 text-[11px] font-medium text-slate-400">
        キュー ({doneCount}/{items.length})
      </div>
      <div className="flex flex-1 items-center gap-1.5 overflow-x-auto py-0.5">
        {items.map((item) => {
          const isActive = item.id === activeQueueId;
          const summary = item.result?.summary;

          return (
            <div
              key={item.id}
              className={`group flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition ${
                isActive
                  ? 'border-sky-400 bg-sky-500/15 text-slate-100'
                  : 'border-slate-700/80 bg-slate-800/70 text-slate-300 hover:border-slate-600'
              }`}
            >
              <button
                type="button"
                disabled={isBusy && !isActive && item.status === 'queued'}
                onClick={() => onSelectQueueItem(item.id)}
                className="flex cursor-pointer items-center gap-1.5 text-left disabled:cursor-not-allowed"
                title={item.fileName}
              >
                {item.status === 'inspecting' ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                ) : item.status === 'queued' ? (
                  <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                ) : item.status === 'error' || summary?.status === 'ng' ? (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                ) : summary?.status === 'warning' ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                )}

                <span className="max-w-[150px] truncate font-medium">{item.fileName}</span>

                {item.status === 'done' && summary && (
                  <span
                    className={`rounded px-1 py-0.5 font-mono text-[10px] font-semibold ${
                      summary.status === 'ng'
                        ? 'bg-rose-500/20 text-rose-300'
                        : summary.status === 'warning'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {summary.status === 'ng'
                      ? `NG ${summary.errorCount}`
                      : summary.status === 'warning'
                        ? `警 ${summary.warningCount}`
                        : 'OK'}
                  </span>
                )}
                {item.status === 'error' && (
                  <span className="rounded bg-rose-500/20 px-1 py-0.5 text-[10px] font-semibold text-rose-300">
                    読込エラー
                  </span>
                )}
              </button>

              <button
                type="button"
                disabled={item.status === 'inspecting'}
                onClick={() => onRemoveQueueItem(item.id)}
                className="cursor-pointer rounded p-0.5 text-slate-500 transition hover:bg-slate-700 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-30"
                title="このファイルをキューとメモリから破棄"
                aria-label={`${item.fileName} をキューから削除`}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

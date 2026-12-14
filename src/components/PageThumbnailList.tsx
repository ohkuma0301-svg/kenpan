import { useEffect, useMemo, useRef } from 'react';
import { BookOpen } from 'lucide-react';
import { DocumentInspectionResult, PageThumbnail } from '../engine/types';
import { buildPageBadgeSummaries } from '../storage/sessionQueue';

interface PageThumbnailListProps {
  document: DocumentInspectionResult;
  thumbnails: PageThumbnail[];
  activePageIndex: number;
  isLoading: boolean;
  onChangePage: (pageIndex: number) => void;
}

function ThumbnailCanvas({ thumbnail }: { thumbnail: PageThumbnail }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (
      thumbnail.width <= 0 ||
      thumbnail.height <= 0 ||
      thumbnail.rgba.length !== thumbnail.width * thumbnail.height * 4
    ) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }

    canvas.width = thumbnail.width;
    canvas.height = thumbnail.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imgData = new ImageData(
        new Uint8ClampedArray(thumbnail.rgba),
        thumbnail.width,
        thumbnail.height,
      );
      ctx.putImageData(imgData, 0, 0);
    }

    return () => {
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [thumbnail]);

  return (
    <canvas
      ref={canvasRef}
      className="max-h-24 max-w-full rounded border border-slate-700/80 bg-white object-contain shadow-sm"
    />
  );
}

export function PageThumbnailList({
  document,
  thumbnails,
  activePageIndex,
  isLoading,
  onChangePage,
}: PageThumbnailListProps) {
  const badges = useMemo(() => buildPageBadgeSummaries(document), [document]);
  const thumbMap = useMemo(
    () => new Map(thumbnails.map((t) => [t.pageIndex, t])),
    [thumbnails],
  );

  if (document.pageCount <= 1) {
    return null;
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5 text-sky-400" />
          <span>ページ一覧 ({document.pageCount})</span>
        </span>
      </div>

      <div className="grid max-h-60 grid-cols-2 gap-2 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/70 p-2">
        {badges.map((badge) => {
          const isActive = badge.pageIndex === activePageIndex;
          const thumb = thumbMap.get(badge.pageIndex);
          return (
            <button
              key={badge.pageNumber}
              type="button"
              disabled={isLoading}
              onClick={() => onChangePage(badge.pageIndex)}
              className={`group flex cursor-pointer flex-col items-center gap-1.5 rounded-md border p-1.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                isActive
                  ? 'border-sky-400 bg-sky-500/15 ring-1 ring-sky-400/40'
                  : 'border-slate-800 bg-slate-900/70 hover:border-slate-700 hover:bg-slate-800/80'
              }`}
            >
              <div className="flex h-20 w-full items-center justify-center overflow-hidden rounded bg-slate-950/70 p-1">
                {thumb ? (
                  <ThumbnailCanvas thumbnail={thumb} />
                ) : (
                  <span className="font-mono text-[11px] text-slate-500">P.{badge.pageNumber}</span>
                )}
              </div>

              <div className="flex w-full items-center justify-between gap-1 text-[10px]">
                <span className="font-mono font-semibold text-slate-200">P.{badge.pageNumber}</span>
                {badge.status === 'ng' ? (
                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono font-semibold text-rose-300">
                    NG {badge.errorCount}
                  </span>
                ) : badge.status === 'warning' ? (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono font-semibold text-amber-300">
                    警告 {badge.warningCount}
                  </span>
                ) : (
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-semibold text-emerald-300">
                    OK
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

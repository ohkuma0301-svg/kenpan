import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  FileUp,
  Loader2,
  Maximize2,
  RotateCcw,
  SquareDashed,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  InspectionProgress,
  PageGeometry,
  PreflightError,
  RenderedPageImage,
} from '../engine/types';

interface PreviewCanvasProps {
  pageGeometry: PageGeometry | null;
  renderedPage: RenderedPageImage | null;
  isLoading: boolean;
  progress: InspectionProgress | null;
  error: PreflightError | null;
  onDropFile: (file: File) => void;
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 8;

interface ViewportState {
  scale: number;
  x: number;
  y: number;
}

function clampScale(value: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, value));
}

function createCenteredViewport(
  containerWidth: number,
  containerHeight: number,
  contentWidth: number,
  contentHeight: number,
  rawScale: number,
): ViewportState {
  const scale = clampScale(rawScale);
  return {
    scale,
    x: (containerWidth - contentWidth * scale) / 2,
    y: (containerHeight - contentHeight * scale) / 2,
  };
}

export function PreviewCanvas({
  pageGeometry,
  renderedPage,
  isLoading,
  progress,
  error,
  onDropFile,
}: PreviewCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragCounterRef = useRef(0);

  const [viewport, setViewport] = useState<ViewportState>({ scale: 1, x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [showTrimBox, setShowTrimBox] = useState(true);
  const [showBleedBox, setShowBleedBox] = useState(true);

  const dragStartRef = useRef({ x: 0, y: 0, originX: 0, originY: 0 });

  const fitToViewport = useCallback(() => {
    const container = containerRef.current;
    if (!container || !renderedPage) return;

    const padding = 48;
    const availW = Math.max(100, container.clientWidth - padding * 2);
    const availH = Math.max(100, container.clientHeight - padding * 2);
    const fitScale = Math.min(availW / renderedPage.width, availH / renderedPage.height, 2);

    setViewport(
      createCenteredViewport(
        container.clientWidth,
        container.clientHeight,
        renderedPage.width,
        renderedPage.height,
        fitScale,
      ),
    );
  }, [renderedPage]);

  const setActualSize = useCallback(() => {
    const container = containerRef.current;
    if (!container || !renderedPage) return;

    // CSS 96dpi 相当の原寸 100% 表示
    setViewport(
      createCenteredViewport(
        container.clientWidth,
        container.clientHeight,
        renderedPage.width,
        renderedPage.height,
        96 / renderedPage.effectiveDpi,
      ),
    );
  }, [renderedPage]);

  // レンダリング済みピクセルを HTML Canvas へ転送
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !renderedPage) return;

    canvas.width = renderedPage.width;
    canvas.height = renderedPage.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imageData = new ImageData(
      new Uint8ClampedArray(renderedPage.rgba),
      renderedPage.width,
      renderedPage.height,
    );
    ctx.putImageData(imageData, 0, 0);
  }, [renderedPage]);

  // ページ読み込み完了時に全体フィット
  useEffect(() => {
    if (renderedPage) {
      fitToViewport();
    }
  }, [renderedPage, fitToViewport]);

  const zoomAtPoint = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      const pivotX = clientX !== undefined ? clientX - rect.left : rect.width / 2;
      const pivotY = clientY !== undefined ? clientY - rect.top : rect.height / 2;

      setViewport((prev) => {
        const nextScale = clampScale(prev.scale * factor);
        const ratio = nextScale / prev.scale;
        return {
          scale: nextScale,
          x: pivotX - (pivotX - prev.x) * ratio,
          y: pivotY - (pivotY - prev.y) * ratio,
        };
      });
    },
    [],
  );

  // React の onWheel はパッシブ登録されるため、preventDefault が確実に効くようネイティブリスナーで登録する
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !renderedPage) return;

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      zoomAtPoint(factor, e.clientX, e.clientY);
    };

    container.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', handleNativeWheel);
    };
  }, [renderedPage, zoomAtPoint]);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!renderedPage || e.button !== 0) return;
    setIsDragging(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      originX: viewport.x,
      originY: viewport.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setViewport((prev) => ({
      ...prev,
      x: dragStartRef.current.originX + dx,
      y: dragStartRef.current.originY + dy,
    }));
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (isLoading) return;
    dragCounterRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragOver(false);
    if (isLoading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onDropFile(file);
    }
  };

  const displayZoomPercent = renderedPage
    ? Math.round(viewport.scale * (renderedPage.effectiveDpi / 96) * 100)
    : 100;

  // MediaBox 基準の pt → レンダリング px 変換倍率
  const mediaWidthPt = pageGeometry
    ? Math.max(1, pageGeometry.mediaBoxPt.x1 - pageGeometry.mediaBoxPt.x0)
    : 1;
  const mediaHeightPt = pageGeometry
    ? Math.max(1, pageGeometry.mediaBoxPt.y1 - pageGeometry.mediaBoxPt.y0)
    : 1;
  const ptToPxX = renderedPage ? renderedPage.width / mediaWidthPt : 1;
  const ptToPxY = renderedPage ? renderedPage.height / mediaHeightPt : 1;

  return (
    <main
      className="relative flex flex-1 flex-col overflow-hidden bg-slate-950"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* キャンバス上部ツールバー */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 text-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!renderedPage}
            onClick={() => zoomAtPoint(1 / 1.25)}
            className="inline-flex cursor-pointer items-center rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            title="縮小"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="w-14 text-center font-mono text-[11px] text-slate-300">
            {displayZoomPercent}%
          </span>
          <button
            type="button"
            disabled={!renderedPage}
            onClick={() => zoomAtPoint(1.25)}
            className="inline-flex cursor-pointer items-center rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            title="拡大"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>

          <div className="mx-1 h-4 w-px bg-slate-700" />

          <button
            type="button"
            disabled={!renderedPage}
            onClick={fitToViewport}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            title="画面全体に合わせる"
          >
            <Maximize2 className="h-3 w-3" />
            <span>全体表示</span>
          </button>
          <button
            type="button"
            disabled={!renderedPage}
            onClick={setActualSize}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            title="原寸 100% で表示"
          >
            <RotateCcw className="h-3 w-3" />
            <span>原寸 100%</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!renderedPage}
            onClick={() => setShowTrimBox((v) => !v)}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
              showTrimBox
                ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-cyan-400" />
            <span>TrimBox（仕上がり）</span>
          </button>

          <button
            type="button"
            disabled={!renderedPage}
            onClick={() => setShowBleedBox((v) => !v)}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
              showBleedBox
                ? 'border-pink-500/60 bg-pink-500/15 text-pink-200'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <SquareDashed className="h-3 w-3 text-pink-400" />
            <span>BleedBox（塗り足し）</span>
          </button>
        </div>
      </div>

      {/* エラーバナー */}
      {error && (
        <div
          role="alert"
          className="mx-4 mt-3 flex items-start gap-3 rounded-lg border border-rose-500/40 bg-rose-950/60 p-3.5 text-xs text-rose-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <div className="space-y-1">
            <p className="font-semibold text-rose-200">{error.message}</p>
            <p className="text-rose-200/80">
              <span className="font-medium text-rose-300">対処法: </span>
              {error.recommendation}
            </p>
          </div>
        </div>
      )}

      {/* メインビューポート */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        className={`relative flex-1 overflow-hidden ${
          renderedPage ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : ''
        }`}
      >
        {/* 空状態のドロップゾーン */}
        {!renderedPage && !isLoading && (
          <div className="flex h-full items-center justify-center p-6">
            <div className="w-full max-w-lg rounded-2xl border-2 border-dashed border-slate-700 bg-slate-900/50 p-8 text-center transition hover:border-sky-500/50">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
                <FileUp className="h-7 w-7" />
              </div>
              <h2 className="text-base font-semibold text-slate-100">
                検版する PDF / Illustrator ファイルをドロップ
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                PackEdge の Normalized PDF / PDF+、および Illustrator の PDF・PDF 互換{' '}
                <code className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">.ai</code>{' '}
                に対応しています（最大 300 MB）。
              </p>
              <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-left text-[11px] leading-relaxed text-slate-400">
                <p>・入稿データはブラウザ内の WebAssembly で処理され、外部サーバーへ送信されません。</p>
                <p>・レガシー <code className="text-slate-300">.grs</code> や PDF 互換なしの <code className="text-slate-300">.ai</code> は非対応です（Normalized PDF / PDF 互換ありで保存してください）。</p>
              </div>
            </div>
          </div>
        )}

        {/* レンダリング済みキャンバス + TrimBox / BleedBox 枠線オーバーレイ */}
        {renderedPage && pageGeometry && (
          <div
            style={{
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
              transformOrigin: '0 0',
              width: renderedPage.width,
              height: renderedPage.height,
            }}
            className="relative bg-white shadow-2xl ring-1 ring-slate-700"
          >
            <canvas
              ref={canvasRef}
              className="block h-full w-full select-none"
              draggable={false}
            />

            <svg
              className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              viewBox={`0 0 ${renderedPage.width} ${renderedPage.height}`}
            >
              {showBleedBox && pageGeometry.hasBleedBox && (
                <rect
                  x={pageGeometry.bleedBoxPt.x0 * ptToPxX}
                  y={pageGeometry.bleedBoxPt.y0 * ptToPxY}
                  width={(pageGeometry.bleedBoxPt.x1 - pageGeometry.bleedBoxPt.x0) * ptToPxX}
                  height={(pageGeometry.bleedBoxPt.y1 - pageGeometry.bleedBoxPt.y0) * ptToPxY}
                  fill="none"
                  stroke="#f472b6"
                  strokeWidth={1.5 / viewport.scale}
                  strokeDasharray={`${6 / viewport.scale} ${4 / viewport.scale}`}
                />
              )}

              {showTrimBox && (
                <rect
                  x={pageGeometry.trimBoxPt.x0 * ptToPxX}
                  y={pageGeometry.trimBoxPt.y0 * ptToPxY}
                  width={(pageGeometry.trimBoxPt.x1 - pageGeometry.trimBoxPt.x0) * ptToPxX}
                  height={(pageGeometry.trimBoxPt.y1 - pageGeometry.trimBoxPt.y0) * ptToPxY}
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth={1.5 / viewport.scale}
                />
              )}
            </svg>
          </div>
        )}

        {/* ドラッグオーバー時のハイライト */}
        {isDragOver && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-sky-950/60 backdrop-blur-[1px]">
            <div className="rounded-xl border-2 border-dashed border-sky-400 bg-slate-900/90 px-8 py-6 text-center shadow-xl">
              <FileUp className="mx-auto mb-2 h-8 w-8 text-sky-400" />
              <p className="text-sm font-semibold text-sky-100">
                ここにドロップして検版を開始
              </p>
            </div>
          </div>
        )}

        {/* 読み込み・解析中オーバーレイ */}
        {isLoading && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/75 backdrop-blur-[2px]">
            <div className="w-80 rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
              <div className="flex items-center gap-2.5 text-sm font-medium text-slate-100">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>ブラウザ内で解析中...</span>
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {progress?.message ?? 'ファイルを読み込んでいます...'}
              </p>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-sky-500 transition-all duration-200"
                  style={{ width: `${progress?.percent ?? 15}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

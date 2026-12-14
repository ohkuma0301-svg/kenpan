import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Crosshair,
  FileUp,
  Loader2,
  Maximize2,
  Pipette,
  RotateCcw,
  SquareDashed,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { compositeSeparations, sampleSeparationsAt } from '../engine/separationComposite';
import {
  buildHalftoneOverlayRgba,
  buildTacHeatmapRgba,
} from '../engine/tacHalftoneAnalyzer';
import {
  DetectedBarcode,
  DisplayOverlayMode,
  EyedropperSample,
  InspectionProgress,
  PageGeometry,
  PageSeparationData,
  PlateInfo,
  PreflightError,
  PreflightIssue,
  PreflightRuleConfig,
  RenderedPageImage,
  WhiteDisplayMode,
} from '../engine/types';

interface PreviewCanvasProps {
  pageGeometry: PageGeometry | null;
  renderedPage: RenderedPageImage | null;
  separations: PageSeparationData | null;
  plates: PlateInfo[];
  ruleConfig: PreflightRuleConfig;
  visiblePlateIds: ReadonlySet<string>;
  whiteDisplayMode: WhiteDisplayMode;
  displayMode: DisplayOverlayMode;
  halftonePlateFilter: string | null;
  pageIssues: PreflightIssue[];
  selectedIssue: PreflightIssue | null;
  selectedBarcode: DetectedBarcode | null;
  focusRequestSeq: number;
  isLoading: boolean;
  progress: InspectionProgress | null;
  error: PreflightError | null;
  externalDragOver?: boolean;
  onDropFiles: (files: File[]) => void;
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
  separations,
  plates,
  ruleConfig,
  visiblePlateIds,
  whiteDisplayMode,
  displayMode,
  halftonePlateFilter,
  pageIssues,
  selectedIssue,
  selectedBarcode,
  focusRequestSeq,
  isLoading,
  progress,
  error,
  externalDragOver = false,
  onDropFiles,
}: PreviewCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragCounterRef = useRef(0);
  const lastHandledFocusSeqRef = useRef(0);

  const [viewport, setViewport] = useState<ViewportState>({ scale: 1, x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [showTrimBox, setShowTrimBox] = useState(true);
  const [showBleedBox, setShowBleedBox] = useState(true);
  const [showIssueMarkers, setShowIssueMarkers] = useState(false);
  const [eyedropper, setEyedropper] = useState<{
    sample: EyedropperSample;
    xMm: number;
    yMm: number;
  } | null>(null);

  const dragStartRef = useRef({ x: 0, y: 0, originX: 0, originY: 0 });

  // 分版フィルタまたは白版強調モードが有効な場合は分版チャンネルからリアルタイム合成する
  const useSeparationComposite = useMemo(() => {
    if (!separations || plates.length === 0) return false;
    const allVisible = plates.every((p) => visiblePlateIds.has(p.id));
    return !allVisible || whiteDisplayMode !== 'normal';
  }, [separations, plates, visiblePlateIds, whiteDisplayMode]);

  const activePixels = useMemo<{
    width: number;
    height: number;
    effectiveDpi: number;
    rgba: Uint8ClampedArray;
  } | null>(() => {
    if (useSeparationComposite && separations) {
      return {
        width: separations.width,
        height: separations.height,
        effectiveDpi: separations.effectiveDpi,
        rgba: compositeSeparations(separations, plates, {
          visiblePlateIds,
          whiteDisplayMode,
        }),
      };
    }
    if (renderedPage) {
      return {
        width: renderedPage.width,
        height: renderedPage.height,
        effectiveDpi: renderedPage.effectiveDpi,
        rgba: renderedPage.rgba,
      };
    }
    return null;
  }, [useSeparationComposite, separations, plates, visiblePlateIds, whiteDisplayMode, renderedPage]);

  const fitToViewport = useCallback(() => {
    const container = containerRef.current;
    if (!container || !activePixels) return;

    const padding = 48;
    const availW = Math.max(100, container.clientWidth - padding * 2);
    const availH = Math.max(100, container.clientHeight - padding * 2);
    const fitScale = Math.min(availW / activePixels.width, availH / activePixels.height, 2);

    setViewport(
      createCenteredViewport(
        container.clientWidth,
        container.clientHeight,
        activePixels.width,
        activePixels.height,
        fitScale,
      ),
    );
  }, [activePixels]);

  const setActualSize = useCallback(() => {
    const container = containerRef.current;
    if (!container || !activePixels) return;

    setViewport(
      createCenteredViewport(
        container.clientWidth,
        container.clientHeight,
        activePixels.width,
        activePixels.height,
        96 / activePixels.effectiveDpi,
      ),
    );
  }, [activePixels]);

  // TAC ヒートマップ / 網点異常オーバーレイ画像
  const analysisOverlay = useMemo<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  } | null>(() => {
    if (!separations || !pageGeometry) return null;
    if (displayMode === 'tac-heatmap') {
      return {
        width: separations.width,
        height: separations.height,
        rgba: buildTacHeatmapRgba(separations, pageGeometry, plates, ruleConfig),
      };
    }
    if (displayMode === 'halftone-anomalies') {
      return {
        width: separations.width,
        height: separations.height,
        rgba: buildHalftoneOverlayRgba(
          separations,
          pageGeometry,
          plates,
          ruleConfig,
          halftonePlateFilter,
        ),
      };
    }
    return null;
  }, [separations, pageGeometry, displayMode, plates, ruleConfig, halftonePlateFilter]);

  useEffect(() => {
    const overlayCanvas = overlayCanvasRef.current;
    if (!overlayCanvas) return;
    if (!analysisOverlay) {
      // 非表示時にバックバッファ（最大 64MB）を確実に解放する
      overlayCanvas.width = 0;
      overlayCanvas.height = 0;
      return;
    }
    overlayCanvas.width = analysisOverlay.width;
    overlayCanvas.height = analysisOverlay.height;
    const ctx = overlayCanvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(
        new ImageData(
          new Uint8ClampedArray(analysisOverlay.rgba),
          analysisOverlay.width,
          analysisOverlay.height,
        ),
        0,
        0,
      );
    }
    return () => {
      overlayCanvas.width = 0;
      overlayCanvas.height = 0;
    };
  }, [analysisOverlay]);

  // キャンバス描画と解放
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!activePixels) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }

    canvas.width = activePixels.width;
    canvas.height = activePixels.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imageData = new ImageData(
        new Uint8ClampedArray(activePixels.rgba),
        activePixels.width,
        activePixels.height,
      );
      ctx.putImageData(imageData, 0, 0);
    }
  }, [activePixels]);

  // アンマウント時にメインキャンバスのバックバッファも明示解放
  useEffect(() => {
    const canvas = canvasRef.current;
    const overlay = overlayCanvasRef.current;
    return () => {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (overlay) {
        overlay.width = 0;
        overlay.height = 0;
      }
    };
  }, []);

  // 新規ページ読み込み完了時に全体フィット
  useEffect(() => {
    if (renderedPage) {
      fitToViewport();
      setEyedropper(null);
    }
    // renderedPage の切替時のみフィットさせる（分版 ON/OFF ではズーム位置を保持）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderedPage]);

  // MediaBox 基準の pt → レンダリング px 変換倍率
  const mediaWidthPt = pageGeometry
    ? Math.max(1, pageGeometry.mediaBoxPt.x1 - pageGeometry.mediaBoxPt.x0)
    : 1;
  const mediaHeightPt = pageGeometry
    ? Math.max(1, pageGeometry.mediaBoxPt.y1 - pageGeometry.mediaBoxPt.y0)
    : 1;
  const ptToPxX = activePixels ? activePixels.width / mediaWidthPt : 1;
  const ptToPxY = activePixels ? activePixels.height / mediaHeightPt : 1;

  // 右ペインの指摘またはバーコードクリック時に該当座標へ自動ズーム＆中央配置
  // focusRequestSeq ごとに 1 回のみ実行し、分版 ON/OFF（activePixels 再生成）でズーム位置がリセットされるのを防ぐ
  useEffect(() => {
    if (focusRequestSeq === 0 || focusRequestSeq === lastHandledFocusSeqRef.current) return;

    const focusTarget =
      selectedIssue?.bboxPt && (!pageGeometry || selectedIssue.pageNumber === pageGeometry.pageNumber)
        ? selectedIssue.bboxPt
        : selectedBarcode?.bboxPt &&
            (!pageGeometry || selectedBarcode.pageNumber === pageGeometry.pageNumber)
          ? selectedBarcode.bboxPt
          : null;

    if (!focusTarget || !activePixels) return;

    const container = containerRef.current;
    if (!container) return;

    lastHandledFocusSeqRef.current = focusRequestSeq;

    const box = focusTarget;
    const boxW = Math.max(16, (box.x1 - box.x0) * ptToPxX);
    const boxH = Math.max(16, (box.y1 - box.y0) * ptToPxY);
    const centerX = ((box.x0 + box.x1) / 2) * ptToPxX;
    const centerY = ((box.y0 + box.y1) / 2) * ptToPxY;

    const targetScale = clampScale(
      Math.min(
        (container.clientWidth * 0.42) / boxW,
        (container.clientHeight * 0.42) / boxH,
        3.5,
      ),
    );

    setViewport({
      scale: targetScale,
      x: container.clientWidth / 2 - centerX * targetScale,
      y: container.clientHeight / 2 - centerY * targetScale,
    });
  }, [focusRequestSeq, selectedIssue, selectedBarcode, activePixels, pageGeometry, ptToPxX, ptToPxY]);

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

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !activePixels) return;

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      zoomAtPoint(factor, e.clientX, e.clientY);
    };

    container.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', handleNativeWheel);
    };
  }, [activePixels, zoomAtPoint]);

  const updateEyedropper = (clientX: number, clientY: number) => {
    if (!separations || !activePixels || plates.length === 0) return;
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const localX = (clientX - rect.left - viewport.x) / viewport.scale;
    const localY = (clientY - rect.top - viewport.y) / viewport.scale;

    if (localX < 0 || localY < 0 || localX >= activePixels.width || localY >= activePixels.height) {
      setEyedropper(null);
      return;
    }

    const sepX = (localX / activePixels.width) * separations.width;
    const sepY = (localY / activePixels.height) * separations.height;
    const sample = sampleSeparationsAt(separations, plates, sepX, sepY);
    const xMm = (localX / activePixels.effectiveDpi) * 25.4;
    const yMm = (localY / activePixels.effectiveDpi) * 25.4;
    setEyedropper({ sample, xMm, yMm });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!activePixels || e.button !== 0) return;
    setIsDragging(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      originX: viewport.x,
      originY: viewport.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isDragging) {
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      setViewport((prev) => ({
        ...prev,
        x: dragStartRef.current.originX + dx,
        y: dragStartRef.current.originY + dy,
      }));
      return;
    }
    updateEyedropper(e.clientX, e.clientY);
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleMouseLeave = () => {
    setIsDragging(false);
    setEyedropper(null);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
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
    const files = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      onDropFiles(files);
    }
  };

  const displayZoomPercent = activePixels
    ? Math.round(viewport.scale * (activePixels.effectiveDpi / 96) * 100)
    : 100;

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
            disabled={!activePixels}
            onClick={() => zoomAtPoint(1 / 1.25)}
            className="inline-flex cursor-pointer items-center rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            title="縮小"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="w-12 text-center font-mono text-[11px] text-slate-300">
            {displayZoomPercent}%
          </span>
          <button
            type="button"
            disabled={!activePixels}
            onClick={() => zoomAtPoint(1.25)}
            className="inline-flex cursor-pointer items-center rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            title="拡大"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>

          <div className="mx-1 h-4 w-px bg-slate-700" />

          <button
            type="button"
            disabled={!activePixels}
            onClick={fitToViewport}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Maximize2 className="h-3 w-3" />
            <span>全体</span>
          </button>
          <button
            type="button"
            disabled={!activePixels}
            onClick={setActualSize}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" />
            <span>100%</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!activePixels}
            onClick={() => setShowTrimBox((v) => !v)}
            className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
              showTrimBox
                ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-cyan-400" />
            <span>TrimBox</span>
          </button>

          <button
            type="button"
            disabled={!activePixels}
            onClick={() => setShowBleedBox((v) => !v)}
            className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
              showBleedBox
                ? 'border-pink-500/60 bg-pink-500/15 text-pink-200'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <SquareDashed className="h-3 w-3 text-pink-400" />
            <span>BleedBox</span>
          </button>

          <button
            type="button"
            disabled={!activePixels}
            onClick={() => setShowIssueMarkers((v) => !v)}
            className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
              showIssueMarkers
                ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Crosshair className="h-3 w-3 text-rose-400" />
            <span>指摘枠</span>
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
        onMouseLeave={handleMouseLeave}
        className={`relative flex-1 overflow-hidden ${
          activePixels ? (isDragging ? 'cursor-grabbing' : 'cursor-crosshair') : ''
        }`}
      >
        {!activePixels && !isLoading && (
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

        {activePixels && pageGeometry && (
          <div
            style={{
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
              transformOrigin: '0 0',
              width: activePixels.width,
              height: activePixels.height,
            }}
            className="relative bg-white shadow-2xl ring-1 ring-slate-700"
          >
            <canvas
              ref={canvasRef}
              className="block h-full w-full select-none"
              draggable={false}
            />

            <canvas
              ref={overlayCanvasRef}
              className={`pointer-events-none absolute inset-0 h-full w-full ${
                analysisOverlay ? 'block' : 'hidden'
              }`}
            />

            <svg
              className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              viewBox={`0 0 ${activePixels.width} ${activePixels.height}`}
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

              {/* 指摘箇所ハイライト: 通常モードでは選択中のみ、マーカーモード／トグル ON 時は全指摘を表示 */}
              {pageIssues.map((issue) => {
                if (!issue.bboxPt) return null;
                const isSelected = selectedIssue?.id === issue.id;
                const showAll = showIssueMarkers || displayMode === 'issues-only';
                if (!showAll && !isSelected) return null;
                const x = issue.bboxPt.x0 * ptToPxX;
                const y = issue.bboxPt.y0 * ptToPxY;
                const w = Math.max(8 / viewport.scale, (issue.bboxPt.x1 - issue.bboxPt.x0) * ptToPxX);
                const h = Math.max(8 / viewport.scale, (issue.bboxPt.y1 - issue.bboxPt.y0) * ptToPxY);
                const strokeColor = issue.severity === 'error' ? '#f43f5e' : '#f59e0b';
                const fillColor =
                  issue.severity === 'error'
                    ? isSelected
                      ? 'rgba(244, 63, 94, 0.28)'
                      : 'rgba(244, 63, 94, 0.12)'
                    : isSelected
                      ? 'rgba(245, 158, 11, 0.28)'
                      : 'rgba(245, 158, 11, 0.12)';

                return (
                  <rect
                    key={issue.id}
                    x={x}
                    y={y}
                    width={w}
                    height={h}
                    fill={fillColor}
                    stroke={strokeColor}
                    strokeWidth={(isSelected ? 3 : 1.5) / viewport.scale}
                  />
                );
              })}
              {/* 選択中バーコードのハイライト枠 */}
              {selectedBarcode &&
                selectedBarcode.pageNumber === pageGeometry.pageNumber && (
                  <rect
                    x={selectedBarcode.bboxPt.x0 * ptToPxX}
                    y={selectedBarcode.bboxPt.y0 * ptToPxY}
                    width={Math.max(
                      8 / viewport.scale,
                      (selectedBarcode.bboxPt.x1 - selectedBarcode.bboxPt.x0) * ptToPxX,
                    )}
                    height={Math.max(
                      8 / viewport.scale,
                      (selectedBarcode.bboxPt.y1 - selectedBarcode.bboxPt.y0) * ptToPxY,
                    )}
                    fill="rgba(56, 189, 248, 0.22)"
                    stroke="#38bdf8"
                    strokeWidth={3 / viewport.scale}
                  />
                )}
            </svg>
          </div>
        )}

        {/* リアルタイムスポイト HUD */}
        {eyedropper && !isLoading && (
          <div className="pointer-events-none absolute right-3 bottom-3 z-20 w-56 rounded-lg border border-slate-700/90 bg-slate-900/95 p-2.5 text-[11px] shadow-2xl backdrop-blur-sm">
            <div className="mb-1.5 flex items-center justify-between border-b border-slate-800 pb-1">
              <div className="flex items-center gap-1 font-semibold text-slate-200">
                <Pipette className="h-3 w-3 text-sky-400" />
                <span>スポイト</span>
              </div>
              <span className="font-mono text-[10px] text-slate-400">
                {eyedropper.xMm.toFixed(1)}, {eyedropper.yMm.toFixed(1)} mm
              </span>
            </div>

            <div className="mb-2 flex items-center justify-between rounded bg-slate-950/90 px-2 py-1">
              <span className="text-[10px] text-slate-400">総インキ量 (TAC)</span>
              <span className="font-mono text-xs font-bold text-sky-300">
                {eyedropper.sample.tacPercent.toFixed(1)}%
              </span>
            </div>

            <div className="space-y-1">
              {eyedropper.sample.plates.map((p) => (
                <div key={p.plateId} className="flex items-center justify-between gap-2 text-[10px]">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-sm ring-1 ring-slate-600"
                      style={{
                        backgroundColor: `rgb(${p.previewRgb[0]}, ${p.previewRgb[1]}, ${p.previewRgb[2]})`,
                      }}
                    />
                    <span className="truncate text-slate-300">{p.name}</span>
                  </div>
                  <span className="shrink-0 font-mono text-slate-100">
                    {p.percent.toFixed(1)}%
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {(isDragOver || externalDragOver) && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-sky-950/60 backdrop-blur-[1px]">
            <div className="rounded-xl border-2 border-dashed border-sky-400 bg-slate-900/90 px-8 py-6 text-center shadow-xl">
              <FileUp className="mx-auto mb-2 h-8 w-8 text-sky-400" />
              <p className="text-sm font-semibold text-sky-100">
                ここにドロップして検版キューへ追加（複数ファイル対応）
              </p>
            </div>
          </div>
        )}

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

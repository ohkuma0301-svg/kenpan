import { ChevronLeft, ChevronRight, FileText, Flame, Ruler } from 'lucide-react';
import { isArtworkPlateRole } from '../engine/plateClassifier';
import {
  DisplayOverlayMode,
  DocumentInspectionResult,
  PageThumbnail,
  PlateRole,
  RenderResolutionDpi,
  RenderedPageImage,
  WhiteDisplayMode,
} from '../engine/types';
import { PageThumbnailList } from './PageThumbnailList';
import { SeparationPanel } from './SeparationPanel';

interface LeftSidebarProps {
  document: DocumentInspectionResult | null;
  thumbnails: PageThumbnail[];
  activePageIndex: number;
  renderedPage: RenderedPageImage | null;
  isLoading: boolean;
  visiblePlateIds: ReadonlySet<string>;
  whiteDisplayMode: WhiteDisplayMode;
  displayMode: DisplayOverlayMode;
  halftonePlateFilter: string | null;
  renderDpi: RenderResolutionDpi;
  onChangePage: (pageIndex: number) => void;
  onTogglePlate: (plateId: string) => void;
  onSetAllVisible: () => void;
  onSetArtworkOnly: () => void;
  onChangePlateRole: (plateId: string, role: PlateRole) => void;
  onChangeWhiteDisplayMode: (mode: WhiteDisplayMode) => void;
  onChangeDisplayMode: (mode: DisplayOverlayMode) => void;
  onChangeHalftonePlateFilter: (plateId: string | null) => void;
  onChangeRenderDpi: (dpi: RenderResolutionDpi) => void;
}

function formatMm(value: number): string {
  return `${value.toFixed(1)} mm`;
}

function formatSourceLabel(format: DocumentInspectionResult['sourceFormat']): string {
  return format === 'ai-pdf-compatible' ? 'Illustrator（PDF 互換 .ai）' : 'PDF';
}

export function LeftSidebar({
  document,
  thumbnails,
  activePageIndex,
  renderedPage,
  isLoading,
  visiblePlateIds,
  whiteDisplayMode,
  displayMode,
  halftonePlateFilter,
  renderDpi,
  onChangePage,
  onTogglePlate,
  onSetAllVisible,
  onSetArtworkOnly,
  onChangePlateRole,
  onChangeWhiteDisplayMode,
  onChangeDisplayMode,
  onChangeHalftonePlateFilter,
  onChangeRenderDpi,
}: LeftSidebarProps) {
  const activePage = document?.pages[activePageIndex] ?? null;
  const artworkPlates = (document?.plates ?? []).filter((p) => isArtworkPlateRole(p.role));

  return (
    <aside className="flex w-76 shrink-0 flex-col border-r border-slate-800 bg-slate-900/90">
      <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
        <section className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <FileText className="h-3.5 w-3.5 text-sky-400" />
            <span>基本情報</span>
          </div>

          {!document ? (
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-400">
              PDF または PDF 互換 <code className="text-slate-300">.ai</code> ファイルを投入すると、ページ数・仕上がりサイズ・塗り足し・分版情報が表示されます。
            </div>
          ) : (
            <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs">
              <dl className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-400">形式</dt>
                  <dd className="font-medium text-slate-200">
                    {formatSourceLabel(document.sourceFormat)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-400">PDF バージョン</dt>
                  <dd className="font-mono text-slate-200">{document.pdfVersion ?? '不明'}</dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-400">総ページ数</dt>
                  <dd className="font-medium text-slate-200">{document.pageCount} ページ</dd>
                </div>
                {document.creator && (
                  <div className="flex items-start justify-between gap-2">
                    <dt className="shrink-0 text-slate-400">作成ソフト</dt>
                    <dd
                      className="max-w-[155px] truncate text-right text-slate-300"
                      title={document.creator}
                    >
                      {document.creator}
                    </dd>
                  </div>
                )}
              </dl>

              {document.pageCount > 1 && (
                <div className="flex items-center justify-between border-t border-slate-800 pt-2.5">
                  <button
                    type="button"
                    disabled={isLoading || activePageIndex <= 0}
                    onClick={() => onChangePage(activePageIndex - 1)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    前へ
                  </button>
                  <span className="font-mono text-[11px] text-slate-300">
                    {activePageIndex + 1} / {document.pageCount}
                  </span>
                  <button
                    type="button"
                    disabled={isLoading || activePageIndex >= document.pageCount - 1}
                    onClick={() => onChangePage(activePageIndex + 1)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    次へ
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {document && (
          <PageThumbnailList
            document={document}
            thumbnails={thumbnails}
            activePageIndex={activePageIndex}
            isLoading={isLoading}
            onChangePage={onChangePage}
          />
        )}

        {activePage && (
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Ruler className="h-3.5 w-3.5 text-cyan-400" />
              <span>ページ {activePage.pageNumber} 寸法・ボックス</span>
            </div>

            <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="font-medium text-cyan-300">仕上がり（TrimBox）</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      activePage.hasTrimBox
                        ? 'bg-cyan-500/15 text-cyan-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {activePage.hasTrimBox ? '設定あり' : '未設定'}
                  </span>
                </div>
                <p className="font-mono text-sm font-semibold text-slate-100">
                  {formatMm(activePage.trimSizeMm.width)} × {formatMm(activePage.trimSizeMm.height)}
                </p>
              </div>

              <div className="border-t border-slate-800 pt-2">
                <div className="mb-1 flex items-center justify-between">
                  <span className="font-medium text-pink-300">塗り足し（BleedBox）</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      activePage.hasBleedBox
                        ? 'bg-pink-500/15 text-pink-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {activePage.hasBleedBox ? '設定あり' : '未設定'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-300">
                  <span>上: {formatMm(activePage.bleedMarginsMm.top)}</span>
                  <span>下: {formatMm(activePage.bleedMarginsMm.bottom)}</span>
                  <span>左: {formatMm(activePage.bleedMarginsMm.left)}</span>
                  <span>右: {formatMm(activePage.bleedMarginsMm.right)}</span>
                </div>
              </div>

              <div className="border-t border-slate-800 pt-2 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">MediaBox</span>
                  <span className="font-mono text-slate-300">
                    {formatMm(activePage.mediaSizeMm.width)} × {formatMm(activePage.mediaSizeMm.height)}
                  </span>
                </div>
                {renderedPage && (
                  <div className="mt-1.5 space-y-1.5 border-t border-slate-800/80 pt-2">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">表示解像度</span>
                      <span className="font-mono text-slate-300">
                        {Math.round(renderedPage.effectiveDpi)} dpi
                        {renderedPage.wasDownscaled ? '（自動調整）' : ''}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {([150, 300] as const).map((dpi) => (
                        <button
                          key={dpi}
                          type="button"
                          disabled={isLoading}
                          onClick={() => onChangeRenderDpi(dpi)}
                          className={`cursor-pointer rounded border px-2 py-1 text-[10px] font-medium transition disabled:opacity-50 ${
                            renderDpi === dpi
                              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                              : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {dpi === 150 ? '150 DPI 標準' : '300 DPI 高精細'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {document && (
          <section className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Flame className="h-3.5 w-3.5 text-amber-400" />
              <span>解析オーバーレイ表示</span>
            </div>
            <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    ['normal', '通常表示'],
                    ['tac-heatmap', 'TAC ヒートマップ'],
                    ['halftone-anomalies', '網点異常'],
                    ['issues-only', 'NG/警告マーカー'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onChangeDisplayMode(mode)}
                    className={`cursor-pointer rounded border px-2 py-1 text-[10px] font-medium transition ${
                      displayMode === mode
                        ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                        : 'border-slate-700 bg-slate-800/80 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {displayMode === 'tac-heatmap' && (
                <div className="flex items-center justify-between rounded bg-slate-900/90 px-2 py-1 text-[10px] text-slate-300">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-amber-400" />
                    85%〜上限
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-rose-500" />
                    上限超過 ({document.appliedRuleConfig.maxTacPercent}%超)
                  </span>
                </div>
              )}

              {displayMode === 'halftone-anomalies' && (
                <div className="space-y-1.5">
                  <select
                    value={halftonePlateFilter ?? ''}
                    onChange={(e) => onChangeHalftonePlateFilter(e.target.value || null)}
                    aria-label="網点異常の対象版を絞り込み"
                    className="w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-200"
                  >
                    <option value="">すべての絵柄版 ({artworkPlates.length})</option>
                    {artworkPlates.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} のみ
                      </option>
                    ))}
                  </select>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded bg-slate-900/90 px-2 py-1 text-[10px] text-slate-300">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-cyan-400" />
                      ハイライト飛び
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-yellow-400" />
                      0%落ち
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-pink-500" />
                      シャドウ潰れ
                    </span>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        <SeparationPanel
          plates={document?.plates ?? []}
          visiblePlateIds={visiblePlateIds}
          whiteDisplayMode={whiteDisplayMode}
          onTogglePlate={onTogglePlate}
          onSetAllVisible={onSetAllVisible}
          onSetArtworkOnly={onSetArtworkOnly}
          onChangePlateRole={onChangePlateRole}
          onChangeWhiteDisplayMode={onChangeWhiteDisplayMode}
        />
      </div>
    </aside>
  );
}

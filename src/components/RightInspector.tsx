import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Crosshair,
  Info,
} from 'lucide-react';
import {
  DocumentInspectionResult,
  IssueCategory,
  IssueSeverity,
  PreflightIssue,
} from '../engine/types';

export type TextUnitMode = 'pt' | 'pt-q';

interface RightInspectorProps {
  document: DocumentInspectionResult | null;
  activePageIndex: number;
  selectedIssueId: string | null;
  textUnitMode: TextUnitMode;
  onSelectIssue: (issue: PreflightIssue) => void;
}

const CATEGORY_LABELS: Record<IssueCategory, string> = {
  geometry: '寸法・塗り足し',
  font: 'フォント・文字',
  image: '画像解像度',
  color: 'カラー空間',
  plate: '版構成',
};

const PT_TO_Q = 25.4 / 72 / 0.25; // 1 Q = 0.25 mm

function formatFontSize(pt: number, unitMode: TextUnitMode): string {
  if (unitMode === 'pt-q') {
    const q = pt * PT_TO_Q;
    return `${pt.toFixed(1)} pt (${q.toFixed(1)} Q)`;
  }
  return `${pt.toFixed(1)} pt`;
}

export function RightInspector({
  document,
  activePageIndex,
  selectedIssueId,
  textUnitMode,
  onSelectIssue,
}: RightInspectorProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | IssueSeverity>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | IssueCategory>('all');
  const [currentPageOnly, setCurrentPageOnly] = useState(false);

  const activePageNumber = activePageIndex + 1;

  const filteredIssues = useMemo(() => {
    if (!document) return [];
    return document.issues.filter((issue) => {
      if (severityFilter !== 'all' && issue.severity !== severityFilter) return false;
      if (categoryFilter !== 'all' && issue.category !== categoryFilter) return false;
      if (currentPageOnly && issue.pageNumber !== activePageNumber) return false;
      return true;
    });
  }, [document, severityFilter, categoryFilter, currentPageOnly, activePageNumber]);

  const summary = document?.summary ?? null;

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-slate-800 bg-slate-900/90">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-800 px-3.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <ClipboardCheck className="h-3.5 w-3.5 text-sky-400" />
          <span>検版インスペクタ</span>
        </div>
        {summary && (
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
              summary.status === 'ng'
                ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40'
                : summary.status === 'warning'
                  ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40'
                  : 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
            }`}
          >
            {summary.status === 'ng'
              ? 'NG（要修正）'
              : summary.status === 'warning'
                ? '警告（要確認）'
                : 'OK（合格）'}
          </span>
        )}
      </div>

      {!document || !summary ? (
        <div className="p-3.5 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5 leading-relaxed text-slate-400">
            ファイルを投入すると、仕上がり／塗り足し・未アウトライン文字・画像実効解像度・RGB/Lab 混在・使用版数の自動チェック結果と修正ガイドが表示されます。
          </div>
        </div>
      ) : (
        <>
          {/* 総合判定サマリー */}
          <div className="shrink-0 space-y-2.5 border-b border-slate-800 bg-slate-950/40 p-3">
            <div className="grid grid-cols-3 gap-2 text-center">
              <button
                type="button"
                onClick={() => setSeverityFilter((v) => (v === 'error' ? 'all' : 'error'))}
                className={`cursor-pointer rounded-lg border p-2 transition ${
                  severityFilter === 'error'
                    ? 'border-rose-500 bg-rose-500/20'
                    : 'border-slate-800 bg-slate-900/80 hover:border-rose-500/50'
                }`}
              >
                <div className="text-[10px] text-rose-300">NG</div>
                <div className="font-mono text-lg font-bold text-rose-400">
                  {summary.errorCount}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSeverityFilter((v) => (v === 'warning' ? 'all' : 'warning'))}
                className={`cursor-pointer rounded-lg border p-2 transition ${
                  severityFilter === 'warning'
                    ? 'border-amber-500 bg-amber-500/20'
                    : 'border-slate-800 bg-slate-900/80 hover:border-amber-500/50'
                }`}
              >
                <div className="text-[10px] text-amber-300">警告</div>
                <div className="font-mono text-lg font-bold text-amber-400">
                  {summary.warningCount}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSeverityFilter('all')}
                className={`cursor-pointer rounded-lg border p-2 transition ${
                  severityFilter === 'all'
                    ? 'border-sky-500/60 bg-sky-500/15'
                    : 'border-slate-800 bg-slate-900/80 hover:border-slate-700'
                }`}
              >
                <div className="text-[10px] text-slate-400">印刷版数</div>
                <div className="font-mono text-lg font-bold text-slate-200">
                  {summary.printablePlateCount}
                </div>
              </button>
            </div>

            {/* カテゴリ・ページフィルタ */}
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as 'all' | IssueCategory)}
                className="flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
                aria-label="カテゴリで絞り込み"
              >
                <option value="all">すべてのカテゴリ ({document.issues.length})</option>
                {(Object.keys(CATEGORY_LABELS) as IssueCategory[]).map((cat) => {
                  const count = document.issues.filter((i) => i.category === cat).length;
                  return (
                    <option key={cat} value={cat}>
                      {CATEGORY_LABELS[cat]} ({count})
                    </option>
                  );
                })}
              </select>

              {document.pageCount > 1 && (
                <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={currentPageOnly}
                    onChange={(e) => setCurrentPageOnly(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>P.{activePageNumber} のみ</span>
                </label>
              )}
            </div>
          </div>

          {/* 指摘リスト */}
          <div className="flex-1 space-y-2 overflow-y-auto p-3 text-xs">
            {document.issues.length === 0 ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/40 p-4 text-center">
                <CheckCircle2 className="mx-auto mb-2 h-7 w-7 text-emerald-400" />
                <p className="font-semibold text-emerald-200">基本構造チェック合格</p>
                <p className="mt-1 text-[11px] leading-relaxed text-emerald-200/75">
                  塗り足し・フォント・画像解像度・カラー空間・使用版数のすべての基準を満たしています。
                </p>
              </div>
            ) : filteredIssues.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-center text-slate-400">
                現在のフィルタ条件に一致する指摘はありません。
              </div>
            ) : (
              filteredIssues.map((issue) => {
                const isSelected = issue.id === selectedIssueId;
                const isError = issue.severity === 'error';
                const isWarning = issue.severity === 'warning';

                return (
                  <div
                    key={issue.id}
                    onClick={() => onSelectIssue(issue)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectIssue(issue);
                      }
                    }}
                    className={`cursor-pointer rounded-lg border p-2.5 transition ${
                      isSelected
                        ? isError
                          ? 'border-rose-400 bg-rose-950/50 ring-1 ring-rose-400/50'
                          : 'border-amber-400 bg-amber-950/50 ring-1 ring-amber-400/50'
                        : 'border-slate-800 bg-slate-950/70 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {isError ? (
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                      ) : isWarning ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      ) : (
                        <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-medium leading-snug text-slate-100">
                            {issue.title}
                          </span>
                          {isSelected ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                            {CATEGORY_LABELS[issue.category]}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-400">
                            P.{issue.pageNumber}
                          </span>
                          {issue.measuredValue && (
                            <span className="font-mono text-slate-300">
                              実測:{' '}
                              {issue.fontSizePt !== undefined
                                ? formatFontSize(issue.fontSizePt, textUnitMode)
                                : issue.measuredValue}
                            </span>
                          )}
                          {issue.bboxPt && (
                            <span
                              className="ml-auto inline-flex items-center gap-0.5 text-sky-400"
                              title="クリックしてキャンバス上の該当箇所へズーム"
                            >
                              <Crosshair className="h-3 w-3" />
                              <span>位置表示</span>
                            </span>
                          )}
                        </div>

                        {isSelected && (
                          <div className="mt-2.5 space-y-2 border-t border-slate-800/90 pt-2 text-[11px] leading-relaxed">
                            <p className="text-slate-300">{issue.detail}</p>
                            {issue.thresholdValue && (
                              <p className="font-mono text-[10px] text-slate-400">
                                基準値: {issue.thresholdValue}
                              </p>
                            )}
                            <div className="rounded bg-slate-900/90 p-2 text-slate-200 ring-1 ring-slate-700/80">
                              <span className="font-semibold text-sky-300">修正ガイド: </span>
                              {issue.recommendation}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </aside>
  );
}

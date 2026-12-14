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
  QrCode,
} from 'lucide-react';
import {
  DetectedBarcode,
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
  selectedBarcodeId: string | null;
  textUnitMode: TextUnitMode;
  currentPageOnly: boolean;
  onChangeCurrentPageOnly: (value: boolean) => void;
  onSelectIssue: (issue: PreflightIssue) => void;
  onSelectBarcode: (barcode: DetectedBarcode) => void;
}

const CATEGORY_LABELS: Record<IssueCategory, string> = {
  geometry: '寸法・塗り足し',
  font: 'フォント・文字',
  image: '画像解像度',
  color: 'カラー空間',
  plate: '版構成',
  overprint: '抜き型・白版・OP',
  hairline: '細線・アウトライン',
  tac: '総インキ量 (TAC)',
  halftone: '網点（飛び/潰れ）',
  barcode: 'バーコード',
};

const PT_TO_Q = 25.4 / 72 / 0.25; // 1 Q = 0.25 mm

function formatFontSize(pt: number, unitMode: TextUnitMode): string {
  if (unitMode === 'pt-q') {
    const q = pt * PT_TO_Q;
    return `${pt.toFixed(1)} pt (${q.toFixed(1)} Q)`;
  }
  return `${pt.toFixed(1)} pt`;
}

type SeverityFilter = 'all' | IssueSeverity | 'ok';

export function RightInspector({
  document,
  activePageIndex,
  selectedIssueId,
  selectedBarcodeId,
  textUnitMode,
  currentPageOnly,
  onChangeCurrentPageOnly,
  onSelectIssue,
  onSelectBarcode,
}: RightInspectorProps) {
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | IssueCategory>('all');

  const activePageNumber = activePageIndex + 1;

  const barcodeById = useMemo(
    () => new Map((document?.barcodes ?? []).map((b) => [b.id, b])),
    [document],
  );

  const filteredBarcodes = useMemo(() => {
    if (!document) return [];
    if (categoryFilter !== 'all' && categoryFilter !== 'barcode') return [];
    return document.barcodes.filter(
      (bc) => !currentPageOnly || bc.pageNumber === activePageNumber,
    );
  }, [document, categoryFilter, currentPageOnly, activePageNumber]);

  const filteredIssues = useMemo(() => {
    if (!document || severityFilter === 'ok') return [];
    return document.issues.filter((issue) => {
      if (severityFilter !== 'all' && issue.severity !== severityFilter) return false;
      if (categoryFilter !== 'all' && issue.category !== categoryFilter) return false;
      if (currentPageOnly && issue.pageNumber !== activePageNumber) return false;
      return true;
    });
  }, [document, severityFilter, categoryFilter, currentPageOnly, activePageNumber]);

  const filteredPassedChecks = useMemo(() => {
    if (!document) return [];
    if (severityFilter !== 'all' && severityFilter !== 'ok') return [];
    return document.summary.passedChecks.filter(
      (chk) => categoryFilter === 'all' || chk.category === categoryFilter,
    );
  }, [document, severityFilter, categoryFilter]);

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
          {/* 総合判定サマリー（NG / 警告 / OK） */}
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
                onClick={() => setSeverityFilter((v) => (v === 'ok' ? 'all' : 'ok'))}
                className={`cursor-pointer rounded-lg border p-2 transition ${
                  severityFilter === 'ok'
                    ? 'border-emerald-500 bg-emerald-500/20'
                    : 'border-slate-800 bg-slate-900/80 hover:border-emerald-500/50'
                }`}
              >
                <div className="text-[10px] text-emerald-300">OK</div>
                <div className="font-mono text-lg font-bold text-emerald-400">
                  {summary.okCount}
                </div>
              </button>
            </div>

            <div className="flex items-center justify-between rounded bg-slate-900/70 px-2.5 py-1 text-[11px] text-slate-400">
              <span>印刷対象版数（抜き型除外）</span>
              <span className="font-mono font-semibold text-slate-200">
                {summary.printablePlateCount} 版
              </span>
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
                    onChange={(e) => onChangeCurrentPageOnly(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>P.{activePageNumber} のみ</span>
                </label>
              )}
            </div>
          </div>

          {/* 指摘・OK チェック結果リスト */}
          <div className="flex-1 space-y-2 overflow-y-auto p-3 text-xs">
            {filteredIssues.length === 0 &&
            filteredPassedChecks.length === 0 &&
            filteredBarcodes.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-center text-slate-400">
                現在のフィルタ条件に一致する項目はありません。
              </div>
            ) : (
              <>
                {filteredIssues.map((issue) => {
                  const isSelected = issue.id === selectedIssueId;
                  const isError = issue.severity === 'error';
                  const isWarning = issue.severity === 'warning';
                  const linkedBarcode = issue.barcodeId
                    ? barcodeById.get(issue.barcodeId)
                    : undefined;
                  const formattedMeasured =
                    issue.fontSizePt !== undefined
                      ? issue.ruleId === 'font-not-outlined' && issue.measuredValue
                        ? `${formatFontSize(issue.fontSizePt, textUnitMode)} / ${issue.measuredValue}`
                        : formatFontSize(issue.fontSizePt, textUnitMode)
                      : issue.measuredValue;
                  const formattedThreshold =
                    issue.thresholdPt !== undefined
                      ? `${formatFontSize(issue.thresholdPt, textUnitMode)} 以上`
                      : issue.thresholdValue;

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
                            {formattedMeasured && (
                              <span className="font-mono text-slate-300">
                                実測: {formattedMeasured}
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
                              {formattedThreshold && (
                                <p className="font-mono text-[10px] text-slate-400">
                                  基準値: {formattedThreshold}
                                </p>
                              )}
                              {linkedBarcode && (
                                <div className="space-y-1 rounded bg-slate-950/90 p-2 font-mono text-[10px] text-slate-300 ring-1 ring-slate-800">
                                  <div>
                                    種別 / 値: {linkedBarcode.format} / {linkedBarcode.text}
                                  </div>
                                  <div>
                                    寸法:{' '}
                                    {linkedBarcode.widthMm.toFixed(1)}×
                                    {linkedBarcode.heightMm.toFixed(1)} mm
                                    {linkedBarcode.magnification !== undefined
                                      ? `（倍率 約 ${linkedBarcode.magnification.toFixed(2)} 倍）`
                                      : ''}
                                  </div>
                                  <div>
                                    使用版:{' '}
                                    {linkedBarcode.usedArtworkPlates.length > 0
                                      ? linkedBarcode.usedArtworkPlates
                                          .map((p) => `${p.plateName} ${p.percent}%`)
                                          .join(' + ')
                                      : '絵柄版なし'}
                                  </div>
                                </div>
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
                })}

                {filteredPassedChecks.map((chk) => (
                  <div
                    key={chk.category}
                    className="rounded-lg border border-emerald-500/25 bg-emerald-950/25 p-2.5"
                  >
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-emerald-200">{chk.title}</p>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-emerald-200/70">
                          {chk.detail}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}

                {/* 検出バーコード一覧サマリー */}
                {filteredBarcodes.length > 0 && (
                  <div className="mt-3 space-y-1.5 border-t border-slate-800 pt-3">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                      <QrCode className="h-3.5 w-3.5 text-sky-400" />
                      <span>検出バーコード一覧 ({filteredBarcodes.length})</span>
                    </div>
                    {filteredBarcodes.map((bc) => {
                          const isSelected = bc.id === selectedBarcodeId;
                          const isMulti = bc.usedArtworkPlates.length >= 2;
                          return (
                            <button
                              key={bc.id}
                              type="button"
                              onClick={() => onSelectBarcode(bc)}
                              className={`w-full cursor-pointer rounded-lg border p-2 text-left transition ${
                                isSelected
                                  ? 'border-sky-400 bg-sky-950/40 ring-1 ring-sky-400/50'
                                  : 'border-slate-800 bg-slate-950/70 hover:border-slate-700 hover:bg-slate-900'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                                  {bc.format}
                                </span>
                                <span className="font-mono text-[10px] text-slate-400">
                                  P.{bc.pageNumber} / {bc.widthMm.toFixed(1)}×{bc.heightMm.toFixed(1)}mm
                                  {bc.magnification !== undefined
                                    ? ` (${bc.magnification.toFixed(2)}倍)`
                                    : ''}
                                </span>
                              </div>
                              <p className="mt-1 truncate font-mono text-[11px] font-medium text-slate-100">
                                {bc.text}
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
                                <span
                                  className={`rounded px-1.5 py-0.5 ${
                                    isMulti
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : 'bg-emerald-500/15 text-emerald-300'
                                  }`}
                                >
                                  {bc.usedArtworkPlates.length > 0
                                    ? bc.usedArtworkPlates
                                        .map((p) => `${p.plateName} ${p.percent}%`)
                                        .join(' + ')
                                    : '絵柄版なし'}
                                </span>
                                {bc.checkDigitValid !== null && (
                                  <span
                                    className={`rounded px-1.5 py-0.5 ${
                                      bc.checkDigitValid
                                        ? 'bg-emerald-500/15 text-emerald-300'
                                        : 'bg-rose-500/20 text-rose-300'
                                    }`}
                                  >
                                    {bc.checkDigitValid ? 'CD OK' : 'CD 不正'}
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </aside>
  );
}

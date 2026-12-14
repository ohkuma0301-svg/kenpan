import {
  CheckProfile,
  DocumentInspectionResult,
  PageThumbnail,
  PlateRoleOverrides,
  PreflightError,
} from '../engine/types';

/** 未操作・経過時間によるメモリ上データ自動破棄の既定 TTL（24 時間） */
export const AUTO_PURGE_TTL_MS = 24 * 60 * 60 * 1000;

export type QueueItemStatus = 'queued' | 'inspecting' | 'done' | 'error';

export interface FileQueueItem {
  id: string;
  file: File | null;
  fileName: string;
  fileSizeBytes: number;
  addedAtMs: number;
  lastAccessedAtMs: number;
  status: QueueItemStatus;
  result?: DocumentInspectionResult;
  /** この結果の検査・再検査時に実際に適用されたプロファイルのスナップショット */
  appliedProfile?: CheckProfile;
  thumbnails?: PageThumbnail[];
  error?: PreflightError;
  plateRoleOverrides: PlateRoleOverrides;
}

export interface PageBadgeSummary {
  pageIndex: number;
  pageNumber: number;
  errorCount: number;
  warningCount: number;
  status: 'ng' | 'warning' | 'ok';
}

export function createQueueItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `q-${crypto.randomUUID()}`;
  }
  return `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createFileQueueItem(file: File, nowMs = Date.now()): FileQueueItem {
  return {
    id: createQueueItemId(),
    file,
    fileName: file.name,
    fileSizeBytes: file.size,
    addedAtMs: nowMs,
    lastAccessedAtMs: nowMs,
    status: 'queued',
    plateRoleOverrides: {},
  };
}

/**
 * 投入・最終アクセスから TTL（既定 24 時間）を超過したキュー項目の ID 一覧を返す。
 * 実行中（inspecting）の項目は処理破壊を防ぐため対象から除外する。
 */
export function findExpiredQueueItemIds(
  items: readonly FileQueueItem[],
  nowMs: number,
  ttlMs = AUTO_PURGE_TTL_MS,
): string[] {
  return items
    .filter((item) => item.status !== 'inspecting' && nowMs - item.lastAccessedAtMs >= ttlMs)
    .map((item) => item.id);
}

/**
 * 指定 ID（未指定時は全件）を除外した新しい配列を返す（React 状態の不変性を保つ）。
 */
export function purgeQueueItems(
  items: readonly FileQueueItem[],
  targetIds?: ReadonlySet<string>,
): FileQueueItem[] {
  if (!targetIds) return [];
  return items.filter((item) => !targetIds.has(item.id));
}

/**
 * 状態から切り離された項目・タブ終了時のメモリ参照を明示的に手放す。
 */
export function releaseQueueItemReferences(items: readonly FileQueueItem[]): void {
  for (const item of items) {
    item.file = null;
    item.thumbnails = undefined;
    item.result = undefined;
  }
}

/**
 * ページごとの NG / 警告件数と総合ステータスを集計する（左ペインサムネイル一覧バッジ用）。
 */
export function buildPageBadgeSummaries(result: DocumentInspectionResult): PageBadgeSummary[] {
  const summaries: PageBadgeSummary[] = [];
  for (let i = 0; i < result.pageCount; i += 1) {
    const pageNumber = i + 1;
    let errorCount = 0;
    let warningCount = 0;
    for (const issue of result.issues) {
      if (issue.pageNumber !== pageNumber) continue;
      if (issue.severity === 'error') errorCount += 1;
      else if (issue.severity === 'warning') warningCount += 1;
    }
    const status: PageBadgeSummary['status'] =
      errorCount > 0 ? 'ng' : warningCount > 0 ? 'warning' : 'ok';
    summaries.push({
      pageIndex: i,
      pageNumber,
      errorCount,
      warningCount,
      status,
    });
  }
  return summaries;
}

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

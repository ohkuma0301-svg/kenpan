import {
  CheckProfile,
  DocumentInspectionResult,
  InspectionHistoryEntry,
} from '../engine/types';
import { HISTORY_STORE_NAME, runStoreTransaction } from './db';

export const MAX_HISTORY_ENTRIES = 100;

function createHistoryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `hist-${crypto.randomUUID()}`;
  }
  return `hist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 検査結果から永続保存用の軽量サマリーのみを抽出する。
 * 機密保護のため、元ファイルのバイト列・プレビュー画像・分版データは一切含めない。
 */
export function createHistoryEntryFromResult(
  result: DocumentInspectionResult,
  profile: CheckProfile,
  inspectedAt = new Date().toISOString(),
): InspectionHistoryEntry {
  return {
    id: createHistoryId(),
    fileName: result.fileName,
    fileSizeBytes: result.fileSizeBytes,
    inspectedAt,
    profileId: profile.id,
    profileName: profile.name,
    pageCount: result.pageCount,
    errorCount: result.summary.errorCount,
    warningCount: result.summary.warningCount,
    okCount: result.summary.okCount,
    status: result.summary.status,
  };
}

/** ISO 8601 文字列をロケール非依存のコードポイント降順で並べる */
export function sortHistoryDesc(
  entries: readonly InspectionHistoryEntry[],
): InspectionHistoryEntry[] {
  return [...entries].sort((a, b) =>
    b.inspectedAt < a.inspectedAt ? -1 : b.inspectedAt > a.inspectedAt ? 1 : 0,
  );
}

export async function loadInspectionHistory(): Promise<InspectionHistoryEntry[]> {
  try {
    const list = await runStoreTransaction<InspectionHistoryEntry[]>(
      HISTORY_STORE_NAME,
      'readonly',
      (store, setResult) => {
        const req = store.getAll();
        req.onsuccess = () => {
          setResult(sortHistoryDesc((req.result as InspectionHistoryEntry[]) ?? []));
        };
      },
      '検査履歴の読み込みに失敗しました。',
    );
    return list ?? [];
  } catch {
    return [];
  }
}

export async function saveInspectionHistoryEntry(entry: InspectionHistoryEntry): Promise<void> {
  try {
    await runStoreTransaction<void>(
      HISTORY_STORE_NAME,
      'readwrite',
      (store) => {
        store.put(entry);
        const getAllReq = store.getAll();
        getAllReq.onsuccess = () => {
          const all = sortHistoryDesc((getAllReq.result as InspectionHistoryEntry[]) ?? []);
          if (all.length > MAX_HISTORY_ENTRIES) {
            for (const stale of all.slice(MAX_HISTORY_ENTRIES)) {
              store.delete(stale.id);
            }
          }
        };
      },
      '検査履歴の保存に失敗しました。',
    );
  } catch {
    // IndexedDB 非対応・容量制限時は検版処理自体を止めない
  }
}

export async function deleteInspectionHistoryEntry(id: string): Promise<boolean> {
  try {
    await runStoreTransaction<void>(
      HISTORY_STORE_NAME,
      'readwrite',
      (store) => {
        store.delete(id);
      },
      '検査履歴の削除に失敗しました。',
    );
    return true;
  } catch {
    return false;
  }
}

export async function clearInspectionHistory(): Promise<boolean> {
  try {
    await runStoreTransaction<void>(
      HISTORY_STORE_NAME,
      'readwrite',
      (store) => {
        store.clear();
      },
      '検査履歴の全削除に失敗しました。',
    );
    return true;
  } catch {
    return false;
  }
}

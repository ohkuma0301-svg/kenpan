import {
  CheckProfile,
  DocumentInspectionResult,
  InspectionHistoryEntry,
} from '../engine/types';
import { HISTORY_STORE_NAME, openKenpanDatabase } from './db';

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

export function sortHistoryDesc(entries: readonly InspectionHistoryEntry[]): InspectionHistoryEntry[] {
  return [...entries].sort((a, b) => b.inspectedAt.localeCompare(a.inspectedAt));
}

export async function loadInspectionHistory(): Promise<InspectionHistoryEntry[]> {
  try {
    const db = await openKenpanDatabase();
    return await new Promise<InspectionHistoryEntry[]>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE_NAME, 'readonly');
      const req = tx.objectStore(HISTORY_STORE_NAME).getAll();
      req.onsuccess = () => {
        const list = (req.result as InspectionHistoryEntry[]) ?? [];
        resolve(sortHistoryDesc(list));
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function saveInspectionHistoryEntry(entry: InspectionHistoryEntry): Promise<void> {
  try {
    const db = await openKenpanDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE_NAME, 'readwrite');
      const store = tx.objectStore(HISTORY_STORE_NAME);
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

      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('検査履歴の保存に失敗しました。'));
      };
    });
  } catch {
    // IndexedDB 非対応・容量制限時はアプリ動作を止めない
  }
}

export async function deleteInspectionHistoryEntry(id: string): Promise<void> {
  try {
    const db = await openKenpanDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE_NAME, 'readwrite');
      tx.objectStore(HISTORY_STORE_NAME).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('検査履歴の削除に失敗しました。'));
      };
    });
  } catch {
    // ignore
  }
}

export async function clearInspectionHistory(): Promise<void> {
  try {
    const db = await openKenpanDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE_NAME, 'readwrite');
      tx.objectStore(HISTORY_STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('検査履歴の全削除に失敗しました。'));
      };
    });
  } catch {
    // ignore
  }
}

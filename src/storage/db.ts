export const KENPAN_DB_NAME = 'kenpan-preflight-db';
export const KENPAN_DB_VERSION = 2;
export const PROFILE_STORE_NAME = 'customProfiles';
export const HISTORY_STORE_NAME = 'inspectionHistory';

export function openKenpanDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB が利用できない環境です。'));
      return;
    }
    const request = indexedDB.open(KENPAN_DB_NAME, KENPAN_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROFILE_STORE_NAME)) {
        db.createObjectStore(PROFILE_STORE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(HISTORY_STORE_NAME)) {
        db.createObjectStore(HISTORY_STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onblocked = () => {
      reject(
        new Error(
          '他タブでデータベースが使用中のためアップグレードがブロックされました。他タブを閉じて再試行してください。',
        ),
      );
    };
    request.onsuccess = () => {
      const db = request.result;
      // 別タブからのバージョン変更を妨げないよう即座に接続を閉じる
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB を開けませんでした。'));
  });
}

/**
 * 同期例外・oncomplete・onerror・onabort の全経路で必ず db.close() と Promise settle を保証するトランザクションヘルパー。
 */
export async function runStoreTransaction<T>(
  storeName: string,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore, resolveValue: (value: T) => void) => void,
  errorMessage: string,
): Promise<T> {
  const db = await openKenpanDatabase();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let capturedResult: T | undefined;
    let hasResult = false;

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      db.close();
      resolve(capturedResult as T);
    };
    const finishReject = (reason: unknown) => {
      if (settled) return;
      settled = true;
      db.close();
      reject(reason instanceof Error ? reason : new Error(errorMessage));
    };

    try {
      const tx = db.transaction(storeName, mode);
      tx.oncomplete = () => {
        if (!hasResult) {
          capturedResult = undefined;
        }
        finishResolve();
      };
      tx.onerror = () => finishReject(tx.error ?? new Error(errorMessage));
      tx.onabort = () => finishReject(tx.error ?? new Error(`${errorMessage}（中断されました）`));

      const store = tx.objectStore(storeName);
      executor(store, (val) => {
        capturedResult = val;
        hasResult = true;
      });
    } catch (err) {
      finishReject(err);
    }
  });
}

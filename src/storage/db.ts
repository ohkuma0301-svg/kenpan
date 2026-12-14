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
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB を開けませんでした。'));
  });
}

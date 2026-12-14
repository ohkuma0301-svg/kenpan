import { CheckProfile } from '../engine/types';

const DB_NAME = 'kenpan-preflight-db';
const DB_VERSION = 1;
const PROFILE_STORE = 'customProfiles';
const ACTIVE_PROFILE_KEY = 'kenpan.activeProfileId';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB が利用できない環境です。'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROFILE_STORE)) {
        db.createObjectStore(PROFILE_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB を開けませんでした。'));
  });
}

export async function loadCustomProfiles(): Promise<CheckProfile[]> {
  try {
    const db = await openDatabase();
    return await new Promise<CheckProfile[]>((resolve, reject) => {
      const tx = db.transaction(PROFILE_STORE, 'readonly');
      const store = tx.objectStore(PROFILE_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as CheckProfile[]) ?? [];
        resolve(list.map((p) => ({ ...p, isBuiltIn: false })));
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function saveCustomProfile(profile: CheckProfile): Promise<void> {
  if (profile.isBuiltIn) {
    throw new Error('標準プリセットは直接上書きできません。複製してカスタムプロファイルを作成してください。');
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PROFILE_STORE, 'readwrite');
    const store = tx.objectStore(PROFILE_STORE);
    store.put({ ...profile, isBuiltIn: false, updatedAt: new Date().toISOString() });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('プロファイルの保存に失敗しました。'));
    };
  });
}

export async function deleteCustomProfile(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PROFILE_STORE, 'readwrite');
    const store = tx.objectStore(PROFILE_STORE);
    store.delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('プロファイルの削除に失敗しました。'));
    };
  });
}

export function loadSavedActiveProfileId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_PROFILE_KEY);
  } catch {
    return null;
  }
}

export function saveActiveProfileId(profileId: string): void {
  try {
    localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
  } catch {
    // プライベートモード等では無視
  }
}

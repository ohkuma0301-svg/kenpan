import { CheckProfile } from '../engine/types';
import { PROFILE_STORE_NAME, openKenpanDatabase } from './db';

const ACTIVE_PROFILE_KEY = 'kenpan.activeProfileId';

async function runWriteTransaction(
  action: (store: IDBObjectStore) => void,
  errorMessage: string,
): Promise<void> {
  const db = await openKenpanDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PROFILE_STORE_NAME, 'readwrite');
    action(tx.objectStore(PROFILE_STORE_NAME));
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error(errorMessage));
    };
  });
}

export async function loadCustomProfiles(): Promise<CheckProfile[]> {
  try {
    const db = await openKenpanDatabase();
    return await new Promise<CheckProfile[]>((resolve, reject) => {
      const tx = db.transaction(PROFILE_STORE_NAME, 'readonly');
      const req = tx.objectStore(PROFILE_STORE_NAME).getAll();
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
  await runWriteTransaction(
    (store) => {
      store.put({ ...profile, isBuiltIn: false, updatedAt: new Date().toISOString() });
    },
    'プロファイルの保存に失敗しました。',
  );
}

export async function deleteCustomProfile(id: string): Promise<void> {
  await runWriteTransaction(
    (store) => {
      store.delete(id);
    },
    'プロファイルの削除に失敗しました。',
  );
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

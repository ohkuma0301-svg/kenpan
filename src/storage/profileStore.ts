import { CheckProfile } from '../engine/types';
import { PROFILE_STORE_NAME, runStoreTransaction } from './db';

const ACTIVE_PROFILE_KEY = 'kenpan.activeProfileId';

export async function loadCustomProfiles(): Promise<CheckProfile[]> {
  try {
    const list = await runStoreTransaction<CheckProfile[]>(
      PROFILE_STORE_NAME,
      'readonly',
      (store, setResult) => {
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = (req.result as CheckProfile[]) ?? [];
          setResult(rows.map((p) => ({ ...p, isBuiltIn: false })));
        };
      },
      'プロファイルの読み込みに失敗しました。',
    );
    return list ?? [];
  } catch {
    return [];
  }
}

export async function saveCustomProfile(profile: CheckProfile): Promise<void> {
  if (profile.isBuiltIn) {
    throw new Error('標準プリセットは直接上書きできません。複製してカスタムプロファイルを作成してください。');
  }
  await runStoreTransaction<void>(
    PROFILE_STORE_NAME,
    'readwrite',
    (store) => {
      store.put({ ...profile, isBuiltIn: false, updatedAt: new Date().toISOString() });
    },
    'プロファイルの保存に失敗しました。',
  );
}

export async function deleteCustomProfile(id: string): Promise<void> {
  await runStoreTransaction<void>(
    PROFILE_STORE_NAME,
    'readwrite',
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

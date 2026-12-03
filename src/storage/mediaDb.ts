const DB_NAME = 'mc-vtuber-media';
const STORE_NAME = 'backgrounds';
const BG_KEY = 'active-bg';

export interface StoredBackgroundMedia {
  blob: Blob;
  kind: 'image' | 'video';
  name: string;
}

function openMediaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function saveBackgroundBlob(media: StoredBackgroundMedia): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openMediaDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(media, BG_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save background to IndexedDB'));
  });
  db.close();
}

export async function loadBackgroundBlob(): Promise<StoredBackgroundMedia | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openMediaDb();
  const res = await new Promise<StoredBackgroundMedia | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(BG_KEY);
    req.onsuccess = () => resolve((req.result as StoredBackgroundMedia | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Failed to load background from IndexedDB'));
  });
  db.close();
  return res;
}

export async function clearBackgroundBlob(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openMediaDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(BG_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to clear IndexedDB background'));
  });
  db.close();
}

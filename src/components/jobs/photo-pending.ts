import type { PendingPhotoMeta } from "@/lib/jobs-app/photo-outbox";

const databaseName = "oro-photo-outbox";
const storeName = "pending";
let waiting = 0;

export function waitingCount(): number {
  return waiting;
}

export function setWaitingCount(count: number): void {
  waiting = count;
}

export type PendingPhoto = PendingPhotoMeta & { blob: Blob };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The photo could not be kept on this phone."));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The photo could not be kept on this phone."));
  });
}

export async function listPending(): Promise<PendingPhoto[]> {
  const db = await openDb();
  try {
    const rows = await requestToPromise(db.transaction(storeName).objectStore(storeName).getAll());
    return (rows as PendingPhoto[]).filter((row) => row?.blob instanceof Blob).sort((left, right) => left.createdAt - right.createdAt);
  } finally {
    db.close();
  }
}

export async function getPending(key: string): Promise<PendingPhoto | null> {
  const db = await openDb();
  try {
    const row = await requestToPromise(db.transaction(storeName).objectStore(storeName).get(key));
    return (row as PendingPhoto | undefined) ?? null;
  } finally {
    db.close();
  }
}

export async function putPending(photo: Omit<PendingPhoto, "createdAt"> & { createdAt?: number }): Promise<void> {
  const row: PendingPhoto = { ...photo, createdAt: photo.createdAt ?? Date.now() };
  const db = await openDb();
  try {
    await requestToPromise(db.transaction(storeName, "readwrite").objectStore(storeName).put(row));
  } finally {
    db.close();
  }
}

export async function deletePending(key: string): Promise<void> {
  const db = await openDb();
  try {
    await requestToPromise(db.transaction(storeName, "readwrite").objectStore(storeName).delete(key));
  } finally {
    db.close();
  }
}

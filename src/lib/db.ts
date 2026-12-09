import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { PageMeta } from '../types';

export type BlobKind = 'original' | 'processed' | 'thumb';

interface ScannerDB extends DBSchema {
  pages: { key: string; value: PageMeta };
  blobs: { key: string; value: Blob };
}

let dbp: Promise<IDBPDatabase<ScannerDB>> | null = null;
function db() {
  if (!dbp) {
    dbp = openDB<ScannerDB>('doc-scanner', 1, {
      upgrade(d) {
        d.createObjectStore('pages', { keyPath: 'id' });
        d.createObjectStore('blobs');
      },
    });
  }
  return dbp;
}

const bkey = (id: string, kind: BlobKind) => `${id}:${kind}`;

export async function getAllPages(): Promise<PageMeta[]> {
  const all = await (await db()).getAll('pages');
  return all.sort((a, b) => a.order - b.order);
}

export async function putPage(meta: PageMeta) {
  await (await db()).put('pages', meta);
}

export async function putPages(metas: PageMeta[]) {
  const tx = (await db()).transaction('pages', 'readwrite');
  await Promise.all([...metas.map((m) => tx.store.put(m)), tx.done]);
}

export async function getPage(id: string) {
  return (await db()).get('pages', id);
}

export async function putBlob(id: string, kind: BlobKind, blob: Blob) {
  await (await db()).put('blobs', blob, bkey(id, kind));
}

export async function getBlob(id: string, kind: BlobKind): Promise<Blob | undefined> {
  return (await db()).get('blobs', bkey(id, kind));
}

export async function deletePageData(id: string) {
  const tx = (await db()).transaction(['pages', 'blobs'], 'readwrite');
  await Promise.all([
    tx.objectStore('pages').delete(id),
    tx.objectStore('blobs').delete(bkey(id, 'original')),
    tx.objectStore('blobs').delete(bkey(id, 'processed')),
    tx.objectStore('blobs').delete(bkey(id, 'thumb')),
    tx.done,
  ]);
}

export async function clearAll() {
  const tx = (await db()).transaction(['pages', 'blobs'], 'readwrite');
  await Promise.all([tx.objectStore('pages').clear(), tx.objectStore('blobs').clear(), tx.done]);
}

/** Atomic read-modify-write of a page's metadata. */
export async function patchPage(id: string, fn: (m: PageMeta) => PageMeta): Promise<PageMeta | undefined> {
  const tx = (await db()).transaction('pages', 'readwrite');
  const cur = await tx.store.get(id);
  if (!cur) {
    await tx.done;
    return undefined;
  }
  const next = fn(cur);
  await tx.store.put(next);
  await tx.done;
  return next;
}

/** Atomically rewrites the `order` field from an ordered id list. */
export async function updateOrders(ids: string[]) {
  const tx = (await db()).transaction('pages', 'readwrite');
  await Promise.all(
    ids.map(async (id, i) => {
      const cur = await tx.store.get(id);
      if (cur && cur.order !== i) await tx.store.put({ ...cur, order: i });
    }),
  );
  await tx.done;
}

/* Sequential background processor: renders full-resolution processed images
 * for pages whose status is 'pending' and persists them to IndexedDB. */
import { loadOpenCV } from './opencv';
import { getBlob, getPage, patchPage, putBlob } from './db';
import { processFull } from '../cv/render';
import { nextFrame } from './image';
import type { PageMeta } from '../types';

type Listener = (meta: PageMeta) => void;
const listeners = new Set<Listener>();
export function onPageProcessed(l: Listener) {
  listeners.add(l);
  return () => listeners.delete(l);
}

type ProgressListener = (s: { pending: number }) => void;
const progressListeners = new Set<ProgressListener>();
export function onQueueProgress(l: ProgressListener) {
  progressListeners.add(l);
  return () => progressListeners.delete(l);
}

const queue: string[] = [];
const waiters = new Map<string, (() => void)[]>();
let running = false;

function emitProgress() {
  progressListeners.forEach((l) => l({ pending: queue.length + (running ? 1 : 0) }));
}

export function enqueue(id: string) {
  if (!queue.includes(id)) queue.push(id);
  emitProgress();
  void run();
}

/** Resolves once the given page has been (re)processed. */
export function whenProcessed(id: string): Promise<void> {
  if (!queue.includes(id) && current !== id) return Promise.resolve();
  return new Promise((r) => waiters.set(id, [...(waiters.get(id) ?? []), r]));
}

export function pendingCount() {
  return queue.length + (running ? 1 : 0);
}

let current: string | null = null;

async function run() {
  if (running) return;
  running = true;
  try {
    const cv = await loadOpenCV();
    while (queue.length) {
      const id = queue.shift()!;
      current = id;
      emitProgress();
      try {
        const meta = await getPage(id);
        const original = meta && (await getBlob(id, 'original'));
        if (!meta || !original) continue;
        const editSnapshot = JSON.stringify(meta.edit);
        const res = await processFull(cv, original, meta.width, meta.edit);
        // If the page was edited/deleted meanwhile, a newer job will handle it.
        const latest = await getPage(id);
        if (!latest || JSON.stringify(latest.edit) !== editSnapshot) continue;
        await putBlob(id, 'processed', res.processed);
        await putBlob(id, 'thumb', res.thumb);
        const updated = await patchPage(id, (m) =>
          JSON.stringify(m.edit) !== editSnapshot
            ? m
            : { ...m, status: 'ready', rev: m.rev + 1, outWidth: res.width, outHeight: res.height },
        );
        if (updated) listeners.forEach((l) => l(updated));
      } catch (e) {
        console.error('page processing failed', id, e);
        const updated = await patchPage(id, (m): PageMeta => ({ ...m, status: 'error' }));
        if (updated) listeners.forEach((l) => l(updated));
      } finally {
        current = null;
        waiters.get(id)?.forEach((r) => r());
        waiters.delete(id);
        await nextFrame(); // keep the UI responsive between pages
      }
    }
  } finally {
    running = false;
    emitProgress();
  }
}

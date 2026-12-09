import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PageEdit, PageMeta, FilterType, Quad } from '../types';
import * as db from '../lib/db';
import { enqueue, onPageProcessed } from '../lib/processor';
import { uid } from '../lib/image';

export interface NewPageInput {
  original: Blob;
  width: number;
  height: number;
  corners: Quad;
}

interface PagesApi {
  pages: PageMeta[];
  loaded: boolean;
  restoredCount: number;
  defaultFilter: FilterType;
  setDefaultFilter: (f: FilterType) => void;
  addPages: (items: NewPageInput[], insertAt?: number) => Promise<PageMeta[]>;
  updateEdit: (id: string, edit: PageEdit) => Promise<void>;
  updateEdits: (changes: { id: string; edit: PageEdit }[]) => Promise<void>;
  removePage: (id: string) => Promise<void>;
  reorder: (ids: string[]) => Promise<void>;
  clearAll: () => Promise<void>;
}

const Ctx = createContext<PagesApi | null>(null);

const FILTER_KEY = 'docscanner.defaultFilter';

export function PagesProvider({ children }: { children: ReactNode }) {
  const [pages, setPages] = useState<PageMeta[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [restoredCount, setRestoredCount] = useState(0);
  const [defaultFilter, setDefaultFilterState] = useState<FilterType>(
    () => (localStorage.getItem(FILTER_KEY) as FilterType) || 'magic',
  );
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  useEffect(() => {
    let alive = true;
    db.getAllPages().then((all) => {
      if (!alive) return;
      setPages(all);
      setRestoredCount(all.length);
      setLoaded(true);
      // Resume anything that was mid-processing when the tab was closed.
      all.filter((p) => p.status !== 'ready').forEach((p) => enqueue(p.id));
    });
    const off = onPageProcessed((meta) =>
      setPages((ps) => ps.map((p) => (p.id === meta.id ? { ...meta, order: p.order } : p))),
    );
    return () => {
      alive = false;
      off();
    };
  }, []);

  const setDefaultFilter = useCallback((f: FilterType) => {
    localStorage.setItem(FILTER_KEY, f);
    setDefaultFilterState(f);
  }, []);

  const persistOrder = useCallback(async (list: PageMeta[]) => {
    const renumbered = list.map((p, i) => ({ ...p, order: i }));
    setPages(renumbered);
    await db.updateOrders(renumbered.map((p) => p.id));
  }, []);

  const addPages = useCallback(
    async (items: NewPageInput[], insertAt?: number) => {
      const created: PageMeta[] = [];
      for (const it of items) {
        const id = uid();
        const meta: PageMeta = {
          id,
          order: 0,
          createdAt: Date.now(),
          width: it.width,
          height: it.height,
          status: 'pending',
          rev: 0,
          edit: {
            corners: it.corners,
            rotation: 0,
            brightness: 0,
            contrast: 0,
            filter: defaultFilter,
            colorDropout: false,
            strokes: [],
          },
        };
        await db.putBlob(id, 'original', it.original);
        await db.putPage(meta);
        created.push(meta);
      }
      const cur = [...pagesRef.current];
      const at = insertAt === undefined || insertAt < 0 || insertAt > cur.length ? cur.length : insertAt;
      cur.splice(at, 0, ...created);
      await persistOrder(cur);
      created.forEach((m) => enqueue(m.id));
      return created;
    },
    [defaultFilter, persistOrder],
  );

  const updateEdits = useCallback(async (changes: { id: string; edit: PageEdit }[]) => {
    const updated: PageMeta[] = [];
    for (const { id, edit } of changes) {
      const m = await db.patchPage(id, (meta) => ({ ...meta, edit, status: 'pending' }));
      if (m) updated.push(m);
    }
    setPages((ps) =>
      ps.map((p) => {
        const u = updated.find((x) => x.id === p.id);
        return u ? { ...u, order: p.order } : p;
      }),
    );
    updated.forEach((m) => enqueue(m.id));
  }, []);

  const updateEdit = useCallback((id: string, edit: PageEdit) => updateEdits([{ id, edit }]), [updateEdits]);

  const removePage = useCallback(
    async (id: string) => {
      await db.deletePageData(id);
      await persistOrder(pagesRef.current.filter((p) => p.id !== id));
    },
    [persistOrder],
  );

  const reorder = useCallback(
    async (ids: string[]) => {
      const map = new Map(pagesRef.current.map((p) => [p.id, p]));
      await persistOrder(ids.map((id) => map.get(id)!).filter(Boolean));
    },
    [persistOrder],
  );

  const clearAll = useCallback(async () => {
    await db.clearAll();
    setPages([]);
  }, []);

  const api = useMemo<PagesApi>(
    () => ({
      pages,
      loaded,
      restoredCount,
      defaultFilter,
      setDefaultFilter,
      addPages,
      updateEdit,
      updateEdits,
      removePage,
      reorder,
      clearAll,
    }),
    [pages, loaded, restoredCount, defaultFilter, setDefaultFilter, addPages, updateEdit, updateEdits, removePage, reorder, clearAll],
  );
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function usePages() {
  const c = useContext(Ctx);
  if (!c) throw new Error('usePages outside provider');
  return c;
}

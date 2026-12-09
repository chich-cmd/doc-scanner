import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Route } from '../App';
import { usePages } from '../store/PagesContext';
import { getBlob } from '../lib/db';
import { loadOpenCV } from '../lib/opencv';
import { blobToBitmap, closeSource, ctx2d, drawScaled, releaseCanvas } from '../lib/image';
import { detectCorners } from '../lib/ingest';
import { copyCanvas, PREVIEW_OUTPUT_MAX, renderBase } from '../cv/render';
import { applyStrokes, rotateStrokes } from '../cv/pipeline';
import { fullQuad, isConvexQuad } from '../cv/edgeDetection';
import { FILTER_LABELS, type FilterType, type PageEdit, type Quad } from '../types';
import { CropEditor } from './edit/CropEditor';
import { EraserLayer } from './edit/EraserLayer';
import { BlobImage } from '../components/BlobImage';
import { CvBadge, ProgressOverlay, toast } from '../components/Overlay';
import {
  IconBack,
  IconCheck,
  IconCrop,
  IconEraser,
  IconExpand,
  IconPages,
  IconPdf,
  IconRotL,
  IconRotR,
  IconScan,
  IconShare,
  IconSliders,
  IconUndo,
  IconWand,
} from '../components/Icons';

type Tab = 'crop' | 'filter' | 'adjust' | 'eraser';
const SRC_MAX = 1600; // preview source resolution
const FILTERS: FilterType[] = ['original', 'magic', 'shadow', 'bw'];

interface Src {
  id: string;
  canvas: HTMLCanvasElement;
  origW: number;
  origH: number;
}

const sameEdit = (a: PageEdit, b: PageEdit) => JSON.stringify(a) === JSON.stringify(b);
const baseKey = (e: PageEdit) =>
  JSON.stringify({ c: e.corners, r: e.rotation, b: e.brightness, k: e.contrast, f: e.filter, d: e.colorDropout });

export function EditScreen({
  route,
  navigate,
  onExport,
}: {
  route: Extract<Route, { name: 'edit' }>;
  navigate: (r: Route) => void;
  onExport: () => void;
}) {
  const { pages, updateEdit, updateEdits, setDefaultFilter } = usePages();
  const [pageId, setPageId] = useState<string | undefined>(route.pageId ?? pages[0]?.id);
  const page = pages.find((p) => p.id === pageId);
  const index = pages.findIndex((p) => p.id === pageId);

  const [draft, setDraft] = useState<PageEdit | null>(page?.edit ?? null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [tab, setTab] = useState<Tab>('filter');
  const [src, setSrc] = useState<Src | null>(null);
  const [rendering, setRendering] = useState(false);
  const [brush, setBrush] = useState(26);
  const [batch, setBatch] = useState<{ ids: string[] } | null>(null);
  const [filterThumbs, setFilterThumbs] = useState<Partial<Record<FilterType, string>>>({});
  const cropStartRef = useRef<Quad | null>(null);

  const viewRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const [viewSize, setViewSize] = useState({ w: 0, h: 0 });
  const [imgBox, setImgBox] = useState({ w: 0, h: 0 });

  /* ---------- commit the draft of the page being left ---------- */
  const commit = useCallback(() => {
    const d = draftRef.current;
    const p = pages.find((x) => x.id === pageId);
    if (d && p && !sameEdit(d, p.edit)) void updateEdit(p.id, d);
  }, [pages, pageId, updateEdit]);
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);

  const goto = (id: string) => {
    if (id === pageId) return;
    commit();
    setPageId(id);
  };

  /* ---------- load page source ---------- */
  useEffect(() => {
    if (!pageId) return;
    const p = pages.find((x) => x.id === pageId);
    if (!p) return;
    setDraft(p.edit);
    setTab((t) => (t === 'crop' ? 'filter' : t));
    let alive = true;
    let made: HTMLCanvasElement | null = null;
    (async () => {
      const blob = await getBlob(p.id, 'original');
      if (!blob || !alive) return;
      const bmp = await blobToBitmap(blob);
      try {
        if (!alive) return;
        made = drawScaled(bmp, SRC_MAX);
        setSrc({ id: p.id, canvas: made, origW: p.width, origH: p.height });
      } finally {
        closeSource(bmp);
      }
    })();
    return () => {
      alive = false;
      releaseCanvas(made);
      releaseCanvas(baseRef.current?.canvas);
      baseRef.current = null;
      setSrc(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);

  // Page deleted elsewhere → pick a neighbour.
  useEffect(() => {
    if (pageId && !page && pages.length) setPageId(pages[Math.min(pages.length - 1, Math.max(0, index))]?.id);
    if (!pages.length) navigate({ name: 'camera' });
  }, [page, pageId, pages, index, navigate]);

  /* ---------- measure view ---------- */
  useLayoutEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setViewSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  /* ---------- live preview rendering ---------- */
  const paint = useCallback(() => {
    const base = baseRef.current?.canvas;
    const c = previewRef.current;
    const d = draftRef.current;
    if (!base || !c || !d) return;
    c.width = base.width;
    c.height = base.height;
    const ctx = ctx2d(c);
    ctx.drawImage(base, 0, 0);
    if (d.strokes.length) {
      const tmp = copyCanvas(base);
      applyStrokes(tmp, d.strokes);
      ctx.drawImage(tmp, 0, 0);
      releaseCanvas(tmp);
    }
    // fit into view
    const pad = 16;
    const s = Math.min((viewSize.w - pad * 2) / base.width, (viewSize.h - pad * 2) / base.height);
    setImgBox({ w: Math.max(1, base.width * s), h: Math.max(1, base.height * s) });
  }, [viewSize]);

  const key = draft && src && tab !== 'crop' ? baseKey(draft) : null;
  useEffect(() => {
    if (!key || !src || !draft) return;
    if (baseRef.current?.key === key) {
      paint();
      return;
    }
    let alive = true;
    setRendering(true);
    const t = setTimeout(async () => {
      try {
        const cv = await loadOpenCV();
        if (!alive) return;
        const canvas = renderBase(cv, src.canvas, src.origW, draftRef.current!, PREVIEW_OUTPUT_MAX);
        if (!alive) {
          releaseCanvas(canvas);
          return;
        }
        releaseCanvas(baseRef.current?.canvas);
        baseRef.current = { key, canvas };
        paint();
      } catch (e) {
        console.error(e);
        toast('미리보기 렌더링 실패');
      } finally {
        if (alive) setRendering(false);
      }
    }, 90);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, src, paint]);

  // Strokes changed → repaint only (no CV work).
  useEffect(() => {
    if (baseRef.current && key && baseRef.current.key === key) paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.strokes]);

  /* ---------- filter thumbnails (small renders of each filter) ---------- */
  const thumbKey = draft && src ? JSON.stringify({ id: src.id, c: draft.corners, d: draft.colorDropout, r: draft.rotation }) : null;
  useEffect(() => {
    if (!thumbKey || !src || tab !== 'filter') return;
    let alive = true;
    const urls: string[] = [];
    (async () => {
      const cv = await loadOpenCV();
      const small = drawScaled(src.canvas, 480);
      try {
        for (const f of FILTERS) {
          if (!alive) return;
          await new Promise((r) => setTimeout(r, 0));
          const d = draftRef.current!;
          const c = renderBase(cv, small, src.origW, { ...d, filter: f, brightness: 0, contrast: 0, strokes: [] }, 160);
          const url = c.toDataURL('image/jpeg', 0.7);
          releaseCanvas(c);
          urls.push(url);
          if (alive) setFilterThumbs((m) => ({ ...m, [f]: url }));
        }
      } finally {
        releaseCanvas(small);
      }
    })().catch(console.error);
    return () => {
      alive = false;
    };
  }, [thumbKey, src, tab]);

  /* ---------- actions ---------- */
  const patch = (p: Partial<PageEdit>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const rotateBy = (delta: 90 | -90) =>
    setDraft((d) =>
      d
        ? {
            ...d,
            rotation: (((d.rotation + delta) % 360) + 360) % 360 as PageEdit['rotation'],
            strokes: rotateStrokes(d.strokes, delta),
          }
        : d,
    );

  const switchTab = (t: Tab) => {
    if (!draft) return;
    if (tab === 'crop' && t !== 'crop') {
      if (!isConvexQuad(draft.corners)) {
        toast('모서리가 꼬여 있어요. 볼록한 사각형으로 조정해 주세요');
        return;
      }
      const moved = cropStartRef.current && JSON.stringify(cropStartRef.current) !== JSON.stringify(draft.corners);
      if (moved && draft.strokes.length) {
        patch({ strokes: [] });
        toast('자르기가 바뀌어 지우개 기록을 초기화했어요');
      }
    }
    if (t === 'crop') cropStartRef.current = draft.corners;
    setTab(t);
  };

  const autoDetect = async () => {
    if (!src) return;
    await loadOpenCV();
    const q = detectCorners(src.canvas);
    if (!q) {
      toast('문서 테두리를 찾지 못했어요');
      return;
    }
    const s = src.origW / src.canvas.width;
    patch({ corners: q.map((p) => ({ x: p.x * s, y: p.y * s })) as Quad });
  };

  // Exports the untouched original photo (e.g. to send it for a bug report).
  const shareOriginal = async () => {
    if (!page) return;
    const blob = await getBlob(page.id, 'original');
    if (!blob) return;
    const file = new File([blob], `original_${index + 1}.jpg`, { type: 'image/jpeg' });
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  const applyFilterAll = async () => {
    if (!draft) return;
    setDefaultFilter(draft.filter);
    const changes = pages.map((p) => ({
      id: p.id,
      edit: p.id === pageId ? draft : { ...p.edit, filter: draft.filter },
    }));
    await updateEdits(changes); // marks all pages 'pending' synchronously in state
    setBatch({ ids: changes.map((c) => c.id) });
  };

  const batchDone = batch ? pages.filter((p) => batch.ids.includes(p.id) && p.status !== 'pending').length : 0;
  const batchTotal = batch ? pages.filter((p) => batch.ids.includes(p.id)).length : 0;
  useEffect(() => {
    if (batch && batchDone >= batchTotal) {
      setBatch(null);
      toast(`${batchTotal}페이지에 '${FILTER_LABELS[draft?.filter ?? 'original']}' 적용 완료`);
    }
  }, [batch, batchDone, batchTotal, draft?.filter]);

  /* ---------- swipe between pages ---------- */
  const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
  const swipeEnabled = tab === 'filter' || tab === 'adjust';
  const onSwipeStart = (e: React.PointerEvent) => {
    if (swipeEnabled) swipe.current = { x: e.clientX, y: e.clientY, t: Date.now() };
  };
  const onSwipeEnd = (e: React.PointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || !swipeEnabled) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - s.t < 700) {
      const next = pages[index + (dx < 0 ? 1 : -1)];
      if (next) goto(next.id);
    }
  };

  const filmRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    filmRef.current?.querySelector<HTMLElement>(`[data-id="${pageId}"]`)?.scrollIntoView({ inline: 'center', behavior: 'smooth', block: 'nearest' });
  }, [pageId]);

  const leave = (r: Route) => {
    commit();
    navigate(r);
  };

  if (!page || !draft) {
    return <div className="absolute inset-0 flex items-center justify-center text-neutral-400">페이지가 없습니다</div>;
  }

  return (
    <div className="absolute inset-0 flex flex-col bg-neutral-950">
      {/* header */}
      <div className="pt-safe flex items-center justify-between px-2 pb-2">
        <button
          aria-label="뒤로"
          className="rounded-full p-2.5 active:bg-white/10"
          onClick={() => leave(route.from === 'camera' ? { name: 'camera' } : { name: 'grid' })}
        >
          <IconBack />
        </button>
        <div className="flex flex-col items-center">
          <span className="text-sm font-semibold tabular-nums">
            {index + 1} / {pages.length}
          </span>
          <CvBadge />
        </div>
        <div className="flex items-center">
          <button aria-label="페이지 정리" className="rounded-full p-2.5 active:bg-white/10" onClick={() => leave({ name: 'grid' })}>
            <IconPages />
          </button>
          <button
            aria-label="PDF 내보내기"
            className="rounded-full p-2.5 text-emerald-400 active:bg-white/10"
            onClick={() => {
              commit();
              onExport();
            }}
          >
            <IconPdf />
          </button>
        </div>
      </div>

      {/* main view */}
      <div
        ref={viewRef}
        className="relative flex-1 overflow-hidden"
        onPointerDown={onSwipeStart}
        onPointerUp={onSwipeEnd}
        onPointerCancel={() => (swipe.current = null)}
      >
        {tab === 'crop' && src ? (
          <CropEditor src={src.canvas} origW={src.origW} origH={src.origH} quad={draft.corners} onChange={(q) => patch({ corners: q })} />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="relative" style={{ width: imgBox.w, height: imgBox.h }}>
              <canvas ref={previewRef} className="h-full w-full bg-white shadow-2xl" style={{ opacity: imgBox.w > 1 ? 1 : 0 }} />
              {tab === 'eraser' && imgBox.w > 1 && (
                <EraserLayer
                  width={imgBox.w}
                  height={imgBox.h}
                  brushPx={brush}
                  onStroke={(s) => setDraft((d) => (d ? { ...d, strokes: [...d.strokes, s] } : d))}
                />
              )}
            </div>
          </div>
        )}
        {(rendering || !src) && (
          <div className="pointer-events-none absolute right-3 top-3 h-6 w-6 animate-spin rounded-full border-2 border-white/20 border-t-emerald-400" />
        )}
      </div>

      {/* tool panel */}
      <div className="min-h-[118px] px-4 pt-2">
        {tab === 'crop' && (
          <div className="flex flex-col items-center gap-2">
          <div className="flex items-center justify-center gap-2">
            <ToolChip onClick={autoDetect} icon={<IconScan width={18} />} label="자동 감지" />
            <ToolChip
              onClick={() => patch({ corners: fullQuad(page.width, page.height) })}
              icon={<IconExpand width={18} />}
              label="전체 선택"
            />
            <ToolChip onClick={() => switchTab('filter')} icon={<IconCheck width={18} />} label="적용" primary />
          </div>
            <button onClick={shareOriginal} className="flex items-center gap-1 text-[11px] text-neutral-400 underline-offset-2 active:text-white">
              <IconShare width={13} height={13} /> 원본 사진 공유 / 저장
            </button>
          </div>
        )}

        {tab === 'filter' && (
          <div>
            <div className="flex justify-between gap-2">
              {FILTERS.map((f) => (
                <button key={f} onClick={() => patch({ filter: f })} className="flex flex-1 flex-col items-center gap-1">
                  <div
                    className={`h-16 w-full overflow-hidden rounded-lg bg-white/10 ring-2 ${
                      draft.filter === f ? 'ring-emerald-400' : 'ring-transparent'
                    }`}
                  >
                    {filterThumbs[f] && <img src={filterThumbs[f]} className="h-full w-full object-cover" />}
                  </div>
                  <span className={`text-[11px] ${draft.filter === f ? 'font-semibold text-emerald-400' : 'text-neutral-400'}`}>
                    {FILTER_LABELS[f]}
                  </span>
                </button>
              ))}
            </div>
            <button
              onClick={applyFilterAll}
              className="mt-2 w-full rounded-lg bg-white/10 py-2 text-xs font-semibold active:bg-white/20"
            >
              현재 필터를 모든 페이지에 일괄 적용 ({pages.length}페이지)
            </button>
          </div>
        )}

        {tab === 'adjust' && (
          <div className="space-y-1">
            <div className="flex items-center justify-center gap-3 pb-1">
              <ToolChip onClick={() => rotateBy(-90)} icon={<IconRotL width={18} />} label="왼쪽 90°" />
              <ToolChip onClick={() => rotateBy(90)} icon={<IconRotR width={18} />} label="오른쪽 90°" />
              <ToolChip onClick={() => patch({ brightness: 0, contrast: 0 })} icon={<IconUndo width={18} />} label="초기화" />
            </div>
            <Slider label="밝기" value={draft.brightness} onChange={(v) => patch({ brightness: v })} />
            <Slider label="대비" value={draft.contrast} onChange={(v) => patch({ contrast: v })} />
          </div>
        )}

        {tab === 'eraser' && (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <span className="w-12 text-xs text-neutral-400">브러시</span>
              <input type="range" min={8} max={70} value={brush} onChange={(e) => setBrush(+e.target.value)} className="flex-1" />
              <span className="flex h-8 w-8 items-center justify-center">
                <span className="rounded-full bg-white" style={{ width: Math.min(32, brush / 2), height: Math.min(32, brush / 2) }} />
              </span>
            </div>
            <div className="flex items-center gap-2">
              <ToolChip
                onClick={() => patch({ strokes: draft.strokes.slice(0, -1) })}
                disabled={!draft.strokes.length}
                icon={<IconUndo width={18} />}
                label={`실행 취소${draft.strokes.length ? ` (${draft.strokes.length})` : ''}`}
              />
              <ToolChip onClick={() => patch({ strokes: [] })} disabled={!draft.strokes.length} label="모두 지우기" />
              <label className="ml-auto flex items-center gap-2 text-xs">
                <span>컬러 필기 제거</span>
                <button
                  role="switch"
                  aria-checked={draft.colorDropout}
                  onClick={() => patch({ colorDropout: !draft.colorDropout })}
                  className={`relative h-6 w-11 rounded-full transition ${draft.colorDropout ? 'bg-emerald-500' : 'bg-white/20'}`}
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
                      draft.colorDropout ? 'left-[22px]' : 'left-0.5'
                    }`}
                  />
                </button>
              </label>
            </div>
            <p className="text-[11px] text-neutral-500">지울 부분을 손가락으로 문지르세요 · 주변 종이색으로 자연스럽게 덮어써요</p>
          </div>
        )}
      </div>

      {/* filmstrip */}
      <div ref={filmRef} className="flex gap-2 overflow-x-auto px-4 py-2 [scrollbar-width:none]">
        {pages.map((p, i) => (
          <button
            key={p.id}
            data-id={p.id}
            onClick={() => goto(p.id)}
            className={`relative h-14 w-11 shrink-0 overflow-hidden rounded-md bg-white/10 ring-2 ${
              p.id === pageId ? 'ring-emerald-400' : 'ring-transparent opacity-60'
            }`}
          >
            {p.rev > 0 && <BlobImage id={p.id} kind="thumb" version={p.rev} className="h-full w-full object-cover" />}
            <span className="absolute bottom-0 left-0 rounded-tr bg-black/70 px-1 text-[9px]">{i + 1}</span>
            {p.status === 'pending' && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              </span>
            )}
          </button>
        ))}
      </div>

      {/* tabs */}
      <div className="pb-safe grid grid-cols-4 border-t border-white/10 pt-1">
        {(
          [
            ['crop', '자르기', IconCrop],
            ['filter', '필터', IconWand],
            ['adjust', '조정', IconSliders],
            ['eraser', '지우개', IconEraser],
          ] as const
        ).map(([t, label, Icon]) => (
          <button
            key={t}
            onClick={() => switchTab(t)}
            className={`flex flex-col items-center gap-0.5 py-1.5 text-[11px] ${tab === t ? 'text-emerald-400' : 'text-neutral-400'}`}
          >
            <Icon width={22} height={22} />
            {label}
          </button>
        ))}
      </div>

      {batch && (
        <ProgressOverlay
          text={`${Math.min(batchDone + 1, batchTotal)} / ${batchTotal} 페이지 처리 중…`}
          done={batchDone}
          total={batchTotal}
        />
      )}
    </div>
  );
}

function ToolChip({
  onClick,
  icon,
  label,
  primary,
  disabled,
}: {
  onClick: () => void;
  icon?: React.ReactNode;
  label: string;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold disabled:opacity-35 ${
        primary ? 'bg-emerald-500 text-black active:bg-emerald-400' : 'bg-white/10 active:bg-white/20'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-10 text-xs text-neutral-400">{label}</span>
      <input type="range" min={-100} max={100} value={value} onChange={(e) => onChange(+e.target.value)} className="flex-1" />
      <span className="w-9 text-right text-xs tabular-nums text-neutral-300">{value > 0 ? `+${value}` : value}</span>
    </div>
  );
}


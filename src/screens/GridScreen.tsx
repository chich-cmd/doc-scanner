import { useRef, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Route } from '../App';
import { usePages } from '../store/PagesContext';
import type { PageMeta } from '../types';
import { BlobImage } from '../components/BlobImage';
import { ProgressOverlay, toast } from '../components/Overlay';
import { ingestFile } from '../lib/ingest';
import { IconBack, IconCamera, IconClose, IconImage, IconPdf, IconTrash, IconWand } from '../components/Icons';

export function GridScreen({ navigate, onExport }: { navigate: (r: Route) => void; onExport: () => void }) {
  const { pages, reorder, removePage, addPages, clearAll } = usePages();
  const [selected, setSelected] = useState<string | null>(null);
  const [importing, setImporting] = useState<{ done: number; total: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // long-press to drag on touch, so normal scrolling still works
    useSensor(TouchSensor, { activationConstraint: { delay: 260, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const selIndex = selected ? pages.findIndex((p) => p.id === selected) : -1;
  const insertAt = selIndex >= 0 ? selIndex + 1 : pages.length;

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = pages.map((p) => p.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    void reorder(arrayMove(ids, from, to));
    navigator.vibrate?.(10);
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    let at = insertAt;
    setImporting({ done: 0, total: list.length });
    try {
      for (let i = 0; i < list.length; i++) {
        try {
          const input = await ingestFile(list[i]);
          await addPages([input], at++);
        } catch (e) {
          console.error(e);
          toast(`${list[i].name}: 이미지를 읽을 수 없어요`);
        }
        setImporting({ done: i + 1, total: list.length });
      }
    } finally {
      setImporting(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const del = async (id: string) => {
    if (selected === id) setSelected(null);
    await removePage(id);
  };

  const newDoc = async () => {
    if (!pages.length || confirm(`현재 ${pages.length}페이지를 모두 삭제하고 새 문서를 시작할까요?`)) {
      await clearAll();
      navigate({ name: 'camera' });
    }
  };

  const posLabel = selIndex >= 0 ? `${selIndex + 1}번 뒤에` : '끝에';

  return (
    <div className="absolute inset-0 flex flex-col bg-neutral-950">
      <div className="pt-safe flex items-center justify-between px-2 pb-2">
        <button aria-label="카메라로" className="rounded-full p-2.5 active:bg-white/10" onClick={() => navigate({ name: 'camera' })}>
          <IconBack />
        </button>
        <h1 className="text-base font-bold">
          페이지 정리 <span className="text-neutral-400">({pages.length})</span>
        </h1>
        <button onClick={newDoc} className="rounded-full px-3 py-2 text-xs font-semibold text-red-300 active:bg-white/10">
          새 문서
        </button>
      </div>
      <p className="px-4 pb-2 text-[11px] text-neutral-500">꾹 눌러 드래그하면 순서를 바꿀 수 있어요 · 탭하면 선택</p>

      <div className="flex-1 overflow-y-auto px-3 pb-4" onClick={() => setSelected(null)}>
        {pages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-neutral-400">
            <p className="text-sm">아직 스캔한 페이지가 없어요</p>
            <button
              onClick={() => navigate({ name: 'camera' })}
              className="rounded-full bg-emerald-500 px-6 py-3 text-sm font-semibold text-black"
            >
              스캔 시작
            </button>
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={pages.map((p) => p.id)} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-3 gap-3 max-[340px]:grid-cols-2">
                {pages.map((p, i) => (
                  <Tile
                    key={p.id}
                    page={p}
                    index={i}
                    selected={selected === p.id}
                    onSelect={() => setSelected((s) => (s === p.id ? null : p.id))}
                    onEdit={() => navigate({ name: 'edit', pageId: p.id, from: 'grid' })}
                    onDelete={() => del(p.id)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </div>

      {/* bottom actions */}
      <div className="pb-safe border-t border-white/10 bg-neutral-950 px-3 pt-2">
        {selected && (
          <div className="mb-2 flex gap-2">
            <button
              onClick={() => navigate({ name: 'edit', pageId: selected, from: 'grid' })}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/10 py-2.5 text-xs font-semibold"
            >
              <IconWand width={16} /> {selIndex + 1}페이지 편집
            </button>
            <button
              onClick={() => del(selected)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-red-500/15 py-2.5 text-xs font-semibold text-red-300"
            >
              <IconTrash width={16} /> 삭제
            </button>
          </div>
        )}
        <div className="flex gap-2">
          <button
            onClick={() => navigate({ name: 'camera', insertAt, returnTo: 'grid' })}
            className="flex flex-1 flex-col items-center gap-0.5 rounded-xl bg-white/10 py-2 text-[11px] font-semibold active:bg-white/20"
          >
            <IconCamera width={20} />
            {posLabel} 촬영
          </button>
          <button
            onClick={() => fileRef.current?.click()}
            className="flex flex-1 flex-col items-center gap-0.5 rounded-xl bg-white/10 py-2 text-[11px] font-semibold active:bg-white/20"
          >
            <IconImage width={20} />
            {posLabel} 파일 추가
          </button>
          <button
            onClick={onExport}
            disabled={!pages.length}
            className="flex flex-[1.3] flex-col items-center gap-0.5 rounded-xl bg-emerald-500 py-2 text-[11px] font-bold text-black active:bg-emerald-400 disabled:opacity-40"
          >
            <IconPdf width={20} />
            PDF 내보내기
          </button>
        </div>
      </div>

      <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => onFiles(e.target.files)} />
      {importing && (
        <ProgressOverlay text={`${importing.done} / ${importing.total} 이미지 불러오는 중…`} done={importing.done} total={importing.total} />
      )}
    </div>
  );
}

function Tile({
  page,
  index,
  selected,
  onSelect,
  onEdit,
  onDelete,
}: {
  page: PageMeta;
  index: number;
  selected: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 20 : undefined,
        touchAction: 'manipulation',
      }}
      {...attributes}
      {...listeners}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onDoubleClick={onEdit}
      className={`relative aspect-[3/4] rounded-lg bg-neutral-800 ring-2 transition-shadow ${
        selected ? 'ring-emerald-400' : 'ring-transparent'
      } ${isDragging ? 'scale-105 opacity-90 shadow-2xl shadow-black' : ''}`}
    >
      {page.rev > 0 ? (
        <BlobImage id={page.id} kind="thumb" version={page.rev} className="h-full w-full rounded-lg object-contain" />
      ) : null}
      {page.status !== 'ready' && (
        <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/40">
          {page.status === 'error' ? (
            <span className="text-xs text-red-300">처리 실패</span>
          ) : (
            <span className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" />
          )}
        </div>
      )}
      <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">{index + 1}</span>
      <button
        aria-label={`${index + 1}페이지 삭제`}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-neutral-700 ring-2 ring-neutral-950 active:bg-red-500"
      >
        <IconClose width={14} height={14} />
      </button>
    </div>
  );
}

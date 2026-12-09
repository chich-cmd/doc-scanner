import { useEffect, useMemo, useRef, useState } from 'react';
import { usePages } from '../store/PagesContext';
import { QUALITY, buildPdf, defaultFileName, estimatePdfSize, formatMB, type Quality } from '../lib/pdf';
import { ProgressOverlay, toast } from '../components/Overlay';
import { IconClose, IconDownload, IconShare } from '../components/Icons';

export function ExportModal({ onClose }: { onClose: () => void }) {
  const { pages } = usePages();
  const [name, setName] = useState(defaultFileName);
  const [quality, setQuality] = useState<Quality>('normal');
  const [estimates, setEstimates] = useState<Partial<Record<Quality, number>>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const cache = useRef<{ key: string; blob: Blob } | null>(null);
  const [readyKey, setReadyKey] = useState<string | null>(null);

  const pagesKey = useMemo(() => pages.map((p) => `${p.id}:${p.rev}:${p.status}`).join('|'), [pages]);
  const buildKey = `${pagesKey}#${quality}`;
  const canShareFiles = typeof navigator !== 'undefined' && 'share' in navigator && 'canShare' in navigator;

  // Size estimates for all three presets (sequential, cancellable).
  useEffect(() => {
    let alive = true;
    setEstimates({});
    (async () => {
      for (const q of [quality, ...(['high', 'normal', 'low'] as Quality[]).filter((x) => x !== quality)]) {
        try {
          const size = await estimatePdfSize(pages, q);
          if (!alive) return;
          setEstimates((e) => ({ ...e, [q]: size }));
        } catch (e) {
          console.error(e);
        }
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagesKey]);

  const fileName = () => {
    const n = name.trim().replace(/[\\/:*?"<>|]+/g, '_') || defaultFileName();
    return /\.pdf$/i.test(n) ? n : `${n}.pdf`;
  };

  const getPdf = async (): Promise<Blob> => {
    if (cache.current?.key === buildKey) return cache.current.blob;
    setProgress({ done: 0, total: pages.length });
    try {
      const blob = await buildPdf(pages, quality, fileName().replace(/\.pdf$/i, ''), (done, total) =>
        setProgress({ done, total }),
      );
      cache.current = { key: buildKey, blob };
      setReadyKey(buildKey);
      return blob;
    } finally {
      setProgress(null);
    }
  };

  const download = async () => {
    try {
      const blob = await getPdf();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      toast(`${fileName()} 저장 (${formatMB(blob.size)})`);
    } catch (e) {
      console.error(e);
      toast('PDF 생성에 실패했어요');
    }
  };

  const share = async () => {
    try {
      const blob = await getPdf();
      const file = new File([blob], fileName(), { type: 'application/pdf' });
      if (!navigator.canShare?.({ files: [file] })) {
        toast('이 브라우저는 파일 공유를 지원하지 않아 다운로드합니다');
        return download();
      }
      await navigator.share({ files: [file], title: fileName() });
    } catch (e) {
      const err = e as DOMException;
      if (err?.name === 'AbortError') return; // user closed the share sheet
      if (err?.name === 'NotAllowedError') {
        // iOS drops the user-activation during long PDF builds — the PDF is
        // cached now, so a second tap shares instantly.
        toast('PDF 준비 완료! 공유하기를 한 번 더 눌러주세요');
        return;
      }
      console.error(e);
      toast('공유에 실패했어요');
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/60" onClick={onClose}>
      <div
        className="pb-safe w-full max-w-lg rounded-t-3xl bg-neutral-900 px-5 pt-3 shadow-2xl ring-1 ring-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20" />
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">PDF 내보내기</h2>
          <button aria-label="닫기" onClick={onClose} className="rounded-full p-2 active:bg-white/10">
            <IconClose />
          </button>
        </div>

        <label className="mb-1 block text-xs text-neutral-400">파일명</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="mb-4 w-full rounded-xl bg-white/10 px-4 py-3 text-sm outline-none ring-emerald-400 focus:ring-2"
          spellCheck={false}
          autoCapitalize="off"
        />

        <label className="mb-1 block text-xs text-neutral-400">
          용량 / 화질 · {pages.length}페이지 · A4
        </label>
        <div className="mb-5 grid grid-cols-3 gap-2">
          {(Object.keys(QUALITY) as Quality[]).map((q) => (
            <button
              key={q}
              onClick={() => setQuality(q)}
              className={`rounded-xl p-3 text-left ring-2 transition ${
                quality === q ? 'bg-emerald-500/15 ring-emerald-400' : 'bg-white/5 ring-transparent'
              }`}
            >
              <div className="text-sm font-bold">{QUALITY[q].label}</div>
              <div className="mt-0.5 text-[10px] leading-tight text-neutral-400">{QUALITY[q].desc}</div>
              <div className={`mt-2 text-xs font-semibold ${quality === q ? 'text-emerald-300' : 'text-neutral-300'}`}>
                {estimates[q] !== undefined ? `≈ ${formatMB(estimates[q]!)}` : <span className="text-neutral-500">계산 중…</span>}
              </div>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3 pb-2">
          <button
            onClick={download}
            disabled={!pages.length}
            className="flex items-center justify-center gap-2 rounded-xl bg-white/10 py-3.5 text-sm font-semibold active:bg-white/20 disabled:opacity-40"
          >
            <IconDownload width={18} /> 기기에 저장
          </button>
          <button
            onClick={share}
            disabled={!pages.length}
            className="flex items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3.5 text-sm font-semibold text-black active:bg-emerald-400 disabled:opacity-40"
          >
            <IconShare width={18} /> {readyKey === buildKey ? '공유하기 (준비됨)' : '공유하기'}
          </button>
        </div>
        {!canShareFiles && <p className="pb-2 text-center text-[11px] text-neutral-500">이 브라우저는 공유 대신 다운로드로 저장돼요</p>}
      </div>
      {progress && (
        <ProgressOverlay
          text={
            progress.done < progress.total
              ? `${progress.done + 1} / ${progress.total} 페이지 처리 중…`
              : 'PDF 파일 마무리 중…'
          }
          done={progress.done}
          total={progress.total}
        />
      )}
    </div>
  );
}

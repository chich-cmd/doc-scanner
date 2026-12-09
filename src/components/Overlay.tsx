import { useEffect, useState } from 'react';
import { getCvState, onCvState, type CvLoadState } from '../lib/opencv';

export function ProgressOverlay({ text, done, total }: { text: string; done?: number; total?: number }) {
  const pct = total ? Math.round(((done ?? 0) / total) * 100) : undefined;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="w-72 rounded-2xl bg-neutral-900 p-6 text-center shadow-2xl ring-1 ring-white/10">
        <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-white/15 border-t-emerald-400" />
        <p className="text-sm font-medium text-white">{text}</p>
        {pct !== undefined && (
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/10">
            <div className="h-full bg-emerald-400 transition-all" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
    </div>
  );
}

export function useCvState() {
  const [s, setS] = useState<CvLoadState>(getCvState());
  useEffect(() => {
    const off = onCvState(setS);
    return () => {
      off();
    };
  }, []);
  return s;
}

export function CvBadge() {
  const s = useCvState();
  if (s === 'ready' || s === 'idle') return null;
  return (
    <div className="pointer-events-none flex items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 text-xs text-white backdrop-blur">
      {s === 'loading' ? (
        <>
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-emerald-400" />
          스캔 엔진(OpenCV) 로딩 중…
        </>
      ) : (
        <span className="text-red-300">스캔 엔진 로딩 실패 — 새로고침 해주세요</span>
      )}
    </div>
  );
}

let toastSetter: ((t: string | null) => void) | null = null;
export function toast(msg: string) {
  toastSetter?.(msg);
}
export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    toastSetter = setMsg;
    return () => {
      toastSetter = null;
    };
  }, []);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 2400);
    return () => clearTimeout(t);
  }, [msg]);
  if (!msg) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+64px)] z-[60] flex justify-center px-6">
      <div className="rounded-full bg-white/95 px-4 py-2 text-sm font-medium text-neutral-900 shadow-lg">{msg}</div>
    </div>
  );
}

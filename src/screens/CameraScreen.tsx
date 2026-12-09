import { useCallback, useEffect, useRef, useState } from 'react';
import type { Route } from '../App';
import { usePages } from '../store/PagesContext';
import { getCvSync } from '../lib/opencv';
import { ctx2d, createCanvas, releaseCanvas } from '../lib/image';
import { detectFromImageData } from '../cv/edgeDetection';
import { ingestFile, ingestSource } from '../lib/ingest';
import type { Quad } from '../types';
import { CvBadge, ProgressOverlay, toast } from '../components/Overlay';
import { BlobImage } from '../components/BlobImage';
import { IconBack, IconFlash, IconFlashOff, IconGrid, IconImage } from '../components/Icons';

const DETECT_INTERVAL = 180; // ms
const DETECT_SIZE = 400; // px, long side of the analysis frame

type CamState = 'starting' | 'live' | 'denied' | 'unavailable';

export function CameraScreen({ route, navigate }: { route: Extract<Route, { name: 'camera' }>; navigate: (r: Route) => void }) {
  const { pages, addPages } = usePages();
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const quadRef = useRef<{ q: Quad; t: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const insertRef = useRef<number | undefined>(route.insertAt);
  const sessionIds = useRef<string[]>([]);

  const [camState, setCamState] = useState<CamState>('starting');
  const [errMsg, setErrMsg] = useState('');
  const [continuous, setContinuous] = useState(() => localStorage.getItem('docscanner.continuous') === '1');
  const [showGrid, setShowGrid] = useState(() => localStorage.getItem('docscanner.grid') === '1');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [flashKey, setFlashKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState<{ done: number; total: number } | null>(null);
  const [lastPageId, setLastPageId] = useState<string | null>(null);

  useEffect(() => localStorage.setItem('docscanner.continuous', continuous ? '1' : '0'), [continuous]);
  useEffect(() => localStorage.setItem('docscanner.grid', showGrid ? '1' : '0'), [showGrid]);

  /* ---------------- camera stream ---------------- */
  useEffect(() => {
    let cancelled = false;
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamState('unavailable');
        setErrMsg('이 브라우저는 카메라를 지원하지 않거나 HTTPS 연결이 아닙니다.');
        return;
      }
      const attempts: MediaStreamConstraints[] = [
        { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } },
        { audio: false, video: { facingMode: { ideal: 'environment' } } },
        { audio: false, video: true },
      ];
      let lastErr: unknown;
      for (const c of attempts) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(c);
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          const v = videoRef.current!;
          v.srcObject = stream;
          await v.play().catch(() => {});
          const track = stream.getVideoTracks()[0];
          const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
          setTorchSupported(!!caps.torch);
          setCamState('live');
          return;
        } catch (e) {
          lastErr = e;
          const name = (e as DOMException)?.name;
          if (name === 'NotAllowedError' || name === 'SecurityError') break;
        }
      }
      const name = (lastErr as DOMException)?.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setCamState('denied');
        setErrMsg('카메라 권한이 거부되었습니다. 브라우저 설정에서 허용하거나 사진을 업로드하세요.');
      } else {
        setCamState('unavailable');
        setErrMsg('사용 가능한 카메라를 찾지 못했습니다. 사진을 업로드해 스캔할 수 있어요.');
      }
    }
    start();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn(!torchOn);
    } catch {
      toast('이 기기에서는 플래시를 켤 수 없어요');
    }
  };

  /* ---------------- live edge detection loop ---------------- */
  useEffect(() => {
    if (camState !== 'live') return;
    const work = createCanvas(DETECT_SIZE, DETECT_SIZE);
    let timer = 0;
    let misses = 0;
    let stopped = false;

    const draw = () => {
      const ov = overlayRef.current;
      const v = videoRef.current;
      if (!ov || !v) return;
      const dpr = window.devicePixelRatio || 1;
      const cw = ov.clientWidth;
      const ch = ov.clientHeight;
      if (ov.width !== Math.round(cw * dpr)) ov.width = Math.round(cw * dpr);
      if (ov.height !== Math.round(ch * dpr)) ov.height = Math.round(ch * dpr);
      const ctx = ov.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      const cur = quadRef.current;
      if (!cur || !v.videoWidth) return;
      // object-fit: cover mapping video → screen
      const s = Math.max(cw / v.videoWidth, ch / v.videoHeight);
      const ox = (cw - v.videoWidth * s) / 2;
      const oy = (ch - v.videoHeight * s) / 2;
      const pts = cur.q.map((p) => ({ x: p.x * s + ox, y: p.y * s + oy }));
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = 'rgba(34,197,94,0.18)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#22c55e';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.fillStyle = '#22c55e';
      pts.forEach((p) => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
        ctx.fill();
      });
    };

    const tick = () => {
      if (stopped) return;
      const started = performance.now();
      const v = videoRef.current;
      const cv = getCvSync();
      if (cv && v && v.videoWidth && !document.hidden) {
        const sc = DETECT_SIZE / Math.max(v.videoWidth, v.videoHeight);
        const w = Math.round(v.videoWidth * sc);
        const h = Math.round(v.videoHeight * sc);
        if (work.width !== w) work.width = w;
        if (work.height !== h) work.height = h;
        const ctx = ctx2d(work);
        ctx.drawImage(v, 0, 0, w, h);
        try {
          const q = detectFromImageData(cv, ctx.getImageData(0, 0, w, h), DETECT_SIZE, 0.15);
          if (q) {
            misses = 0;
            const vq = q.map((p) => ({ x: p.x / sc, y: p.y / sc })) as Quad;
            const prev = quadRef.current?.q;
            // Light temporal smoothing to reduce jitter.
            const sm = prev
              ? (vq.map((p, i) => ({ x: prev[i].x * 0.4 + p.x * 0.6, y: prev[i].y * 0.4 + p.y * 0.6 })) as Quad)
              : vq;
            quadRef.current = { q: sm, t: performance.now() };
          } else if (++misses >= 3) {
            quadRef.current = null;
          }
        } catch (e) {
          console.warn(e);
        }
        draw();
      }
      // Adaptive pacing: slow phones get more idle time so the preview stays smooth.
      const spent = performance.now() - started;
      timer = window.setTimeout(tick, Math.max(DETECT_INTERVAL, spent * 1.5));
    };
    tick();
    const onResize = () => draw();
    window.addEventListener('resize', onResize);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('resize', onResize);
      releaseCanvas(work);
    };
  }, [camState]);

  /* ---------------- capture ---------------- */
  const afterAdd = useCallback(
    (ids: string[]) => {
      sessionIds.current.push(...ids);
      if (insertRef.current !== undefined) insertRef.current += ids.length;
      setLastPageId(ids[ids.length - 1]);
    },
    [],
  );

  const shoot = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || busy) return;
    setBusy(true);
    setFlashKey((k) => k + 1);
    navigator.vibrate?.(15);
    try {
      const live = quadRef.current && performance.now() - quadRef.current.t < 700 ? quadRef.current.q : null;
      const input = await ingestSource(v, live);
      const [meta] = await addPages([input], insertRef.current);
      afterAdd([meta.id]);
      if (!continuous) navigate({ name: 'edit', pageId: meta.id, from: 'camera' });
    } catch (e) {
      console.error(e);
      toast('촬영에 실패했어요');
    } finally {
      setBusy(false);
    }
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files).filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|bmp|gif)$/i.test(f.name));
    if (!list.length) return;
    setImporting({ done: 0, total: list.length });
    const ids: string[] = [];
    try {
      for (let i = 0; i < list.length; i++) {
        try {
          const input = await ingestFile(list[i]);
          const [meta] = await addPages([input], insertRef.current);
          ids.push(meta.id);
          afterAdd([meta.id]);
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
    if (!ids.length) return;
    if (ids.length === 1 && !continuous) navigate({ name: 'edit', pageId: ids[0], from: 'camera' });
    else navigate({ name: 'grid' });
  };

  const finish = () => {
    if (!pages.length) return;
    if (route.returnTo === 'grid' || sessionIds.current.length !== 1) navigate({ name: 'grid' });
    else navigate({ name: 'edit', pageId: sessionIds.current[0], from: 'camera' });
  };

  const badgeId = lastPageId ?? pages[pages.length - 1]?.id;
  const badgePage = pages.find((p) => p.id === badgeId);

  return (
    <div className="absolute inset-0 flex flex-col bg-black">
      {/* viewport */}
      <div className="relative flex-1 overflow-hidden">
        <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" playsInline muted autoPlay />
        <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 h-full w-full" />
        {showGrid && camState === 'live' && (
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute inset-y-0 left-1/3 w-px bg-white/35" />
            <div className="absolute inset-y-0 left-2/3 w-px bg-white/35" />
            <div className="absolute inset-x-0 top-1/3 h-px bg-white/35" />
            <div className="absolute inset-x-0 top-2/3 h-px bg-white/35" />
          </div>
        )}
        {flashKey > 0 && <div key={flashKey} className="animate-shutter pointer-events-none absolute inset-0 bg-white" />}

        {camState !== 'live' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 px-8 text-center">
            {camState === 'starting' ? (
              <div className="h-10 w-10 animate-spin rounded-full border-4 border-white/15 border-t-white" />
            ) : (
              <>
                <p className="text-sm leading-relaxed text-neutral-300">{errMsg}</p>
                <button
                  onClick={() => fileRef.current?.click()}
                  className="rounded-full bg-emerald-500 px-6 py-3 text-sm font-semibold text-black active:bg-emerald-400"
                >
                  사진 / 이미지 업로드
                </button>
              </>
            )}
          </div>
        )}

        {/* top bar */}
        <div className="pt-safe absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/60 to-transparent px-3 pb-6">
          <div className="flex items-center gap-1">
            {(route.returnTo || pages.length > 0) && (
              <button aria-label="뒤로" onClick={finish} className="rounded-full p-2.5 active:bg-white/10">
                <IconBack />
              </button>
            )}
          </div>
          <CvBadge />
          <div className="flex items-center gap-1">
            {torchSupported && (
              <button aria-label="플래시" onClick={toggleTorch} className={`rounded-full p-2.5 ${torchOn ? 'text-yellow-300' : ''}`}>
                {torchOn ? <IconFlash /> : <IconFlashOff />}
              </button>
            )}
            <button
              aria-label="격자"
              onClick={() => setShowGrid((g) => !g)}
              className={`rounded-full p-2.5 ${showGrid ? 'text-emerald-400' : ''}`}
            >
              <IconGrid />
            </button>
          </div>
        </div>
      </div>

      {/* bottom toolbar */}
      <div className="pb-safe bg-black px-6 pt-3">
        <div className="mb-4 flex justify-center">
          <div className="flex rounded-full bg-white/10 p-1 text-xs font-semibold">
            {[
              [false, '단일 촬영'],
              [true, '연속 촬영'],
            ].map(([val, label]) => (
              <button
                key={String(val)}
                onClick={() => setContinuous(val as boolean)}
                className={`rounded-full px-4 py-1.5 transition ${continuous === val ? 'bg-white text-black' : 'text-white/70'}`}
              >
                {label as string}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between">
          <button
            aria-label="이미지 업로드"
            onClick={() => fileRef.current?.click()}
            className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 active:bg-white/20"
          >
            <IconImage />
          </button>

          <button
            aria-label="촬영"
            disabled={camState !== 'live' || busy}
            onClick={shoot}
            className="flex h-20 w-20 items-center justify-center rounded-full border-4 border-white disabled:opacity-40"
          >
            <span className={`h-16 w-16 rounded-full transition active:scale-90 ${continuous ? 'bg-emerald-400' : 'bg-white'}`} />
          </button>

          <button
            aria-label="촬영한 페이지"
            onClick={finish}
            disabled={!pages.length}
            className="relative h-14 w-14 overflow-hidden rounded-xl bg-white/10 ring-2 ring-white/80 disabled:opacity-30 disabled:ring-white/20"
          >
            {badgePage &&
              (badgePage.status === 'pending' && badgePage.rev === 0 ? (
                <span key={badgePage.id} className="animate-pop flex h-full w-full items-center justify-center bg-white/15">
                  <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                </span>
              ) : (
                <BlobImage
                  key={badgePage.id}
                  id={badgePage.id}
                  kind="thumb"
                  version={badgePage.rev}
                  className="animate-pop h-full w-full object-cover"
                />
              ))}
            {pages.length > 0 && (
              <span className="absolute -right-0 -top-0 flex h-6 min-w-6 items-center justify-center rounded-bl-lg bg-emerald-500 px-1 text-xs font-bold text-black">
                {pages.length}
              </span>
            )}
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => onFiles(e.target.files)}
      />
      {importing && <ProgressOverlay text={`${importing.done} / ${importing.total} 이미지 불러오는 중…`} done={importing.done} total={importing.total} />}
    </div>
  );
}

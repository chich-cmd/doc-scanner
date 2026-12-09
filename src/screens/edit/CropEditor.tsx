import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Point, Quad } from '../../types';

const LOUPE = 132; // px
const ZOOM = 2.5;

interface Props {
  src: HTMLCanvasElement; // downscaled original
  origW: number;
  origH: number;
  quad: Quad;
  onChange: (q: Quad) => void;
}

/** Full-image view with draggable 4-corner (and edge) handles and a 2.5x loupe. */
export function CropEditor({ src, origW, origH, quad, onChange }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLCanvasElement>(null);
  const loupeRef = useRef<HTMLCanvasElement>(null);
  const [rect, setRect] = useState({ x: 0, y: 0, w: 0, h: 0, scale: 1 });
  const [drag, setDrag] = useState<{ kind: 'corner' | 'edge'; idx: number; pointerId: number } | null>(null);
  const [loupeRight, setLoupeRight] = useState(false);
  const dragRef = useRef<{ start: Point; startQuad: Quad; grab: Point } | null>(null);
  const quadRef = useRef(quad);
  quadRef.current = quad;

  // Fit the image into the container.
  useLayoutEffect(() => {
    const el = boxRef.current!;
    const measure = () => {
      const pad = 22;
      const cw = el.clientWidth - pad * 2;
      const ch = el.clientHeight - pad * 2;
      const scale = Math.min(cw / origW, ch / origH);
      const w = origW * scale;
      const h = origH * scale;
      setRect({ x: (el.clientWidth - w) / 2, y: (el.clientHeight - h) / 2, w, h, scale });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [origW, origH]);

  // Paint the image.
  useEffect(() => {
    const c = imgRef.current;
    if (!c || !rect.w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(rect.w * dpr);
    c.height = Math.round(rect.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
  }, [src, rect]);

  const toImg = (clientX: number, clientY: number): Point => {
    const b = boxRef.current!.getBoundingClientRect();
    return { x: (clientX - b.left - rect.x) / rect.scale, y: (clientY - b.top - rect.y) / rect.scale };
  };
  const clamp = (p: Point): Point => ({ x: Math.min(origW, Math.max(0, p.x)), y: Math.min(origH, Math.max(0, p.y)) });

  const paintLoupe = (focus: Point) => {
    const c = loupeRef.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== LOUPE * dpr) {
      c.width = LOUPE * dpr;
      c.height = LOUPE * dpr;
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, LOUPE, LOUPE);
    // Region (in original px) visible inside the loupe.
    const z = rect.scale * ZOOM; // screen px per original px
    const k = src.width / origW; // src canvas px per original px
    const half = LOUPE / 2 / z;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(src, (focus.x - half) * k, (focus.y - half) * k, half * 2 * k, half * 2 * k, 0, 0, LOUPE, LOUPE);
    // quad edges
    const map = (p: Point) => ({ x: (p.x - focus.x) * z + LOUPE / 2, y: (p.y - focus.y) * z + LOUPE / 2 });
    const q = quadRef.current.map(map);
    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    // crosshair
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(LOUPE / 2 - 12, LOUPE / 2);
    ctx.lineTo(LOUPE / 2 + 12, LOUPE / 2);
    ctx.moveTo(LOUPE / 2, LOUPE / 2 - 12);
    ctx.lineTo(LOUPE / 2, LOUPE / 2 + 12);
    ctx.stroke();
  };

  const focusOf = (kind: 'corner' | 'edge', idx: number, q: Quad): Point =>
    kind === 'corner'
      ? q[idx]
      : { x: (q[idx].x + q[(idx + 1) % 4].x) / 2, y: (q[idx].y + q[(idx + 1) % 4].y) / 2 };

  const onDown = (kind: 'corner' | 'edge', idx: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const p = toImg(e.clientX, e.clientY);
    const f = focusOf(kind, idx, quad);
    dragRef.current = { start: p, startQuad: quad, grab: { x: f.x - p.x, y: f.y - p.y } };
    setDrag({ kind, idx, pointerId: e.pointerId });
    const sx = f.x * rect.scale + rect.x;
    const sy = f.y * rect.scale + rect.y;
    setLoupeRight(sx < (boxRef.current?.clientWidth ?? 0) / 2 && sy < 200);
    requestAnimationFrame(() => paintLoupe(f));
  };

  const onMove = (e: React.PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId || !dragRef.current) return;
    const p = toImg(e.clientX, e.clientY);
    const { startQuad, start, grab } = dragRef.current;
    const next = [...startQuad] as Quad;
    if (drag.kind === 'corner') {
      next[drag.idx] = clamp({ x: p.x + grab.x, y: p.y + grab.y });
    } else {
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      const a = drag.idx;
      const b = (drag.idx + 1) % 4;
      next[a] = clamp({ x: startQuad[a].x + dx, y: startQuad[a].y + dy });
      next[b] = clamp({ x: startQuad[b].x + dx, y: startQuad[b].y + dy });
    }
    quadRef.current = next;
    onChange(next);
    const f = focusOf(drag.kind, drag.idx, next);
    const sx = f.x * rect.scale + rect.x;
    const sy = f.y * rect.scale + rect.y;
    const w = boxRef.current?.clientWidth ?? 0;
    if (sy < 200) setLoupeRight(sx < w / 2);
    paintLoupe(f);
  };

  const onUp = (e: React.PointerEvent) => {
    if (drag && e.pointerId === drag.pointerId) {
      setDrag(null);
      dragRef.current = null;
    }
  };

  const S = (p: Point) => ({ x: p.x * rect.scale, y: p.y * rect.scale });
  const sq = quad.map(S);
  const mids = sq.map((p, i) => ({ x: (p.x + sq[(i + 1) % 4].x) / 2, y: (p.y + sq[(i + 1) % 4].y) / 2 }));

  return (
    <div ref={boxRef} className="absolute inset-0 touch-none" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <canvas
        ref={imgRef}
        className="absolute"
        style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      />
      {rect.w > 0 && (
        <svg className="absolute overflow-visible" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          <defs>
            <mask id="crop-mask">
              <rect x={-rect.x} y={-rect.y} width="200%" height="200%" fill="white" />
              <polygon points={sq.map((p) => `${p.x},${p.y}`).join(' ')} fill="black" />
            </mask>
          </defs>
          <rect x={0} y={0} width={rect.w} height={rect.h} fill="rgba(0,0,0,0.45)" mask="url(#crop-mask)" />
          <polygon
            points={sq.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="rgba(34,197,94,0.08)"
            stroke="#22c55e"
            strokeWidth={2.5}
            strokeLinejoin="round"
          />
          {mids.map((p, i) => (
            <g key={`m${i}`} onPointerDown={onDown('edge', i)} style={{ cursor: 'move' }}>
              <circle cx={p.x} cy={p.y} r={24} fill="transparent" />
              <rect
                x={p.x - 9}
                y={p.y - 9}
                width={18}
                height={18}
                rx={9}
                fill="#0a0a0a"
                stroke="#22c55e"
                strokeWidth={2.5}
                opacity={drag && !(drag.kind === 'edge' && drag.idx === i) ? 0.35 : 1}
              />
            </g>
          ))}
          {sq.map((p, i) => (
            <g key={`c${i}`} onPointerDown={onDown('corner', i)} style={{ cursor: 'grab' }}>
              <circle cx={p.x} cy={p.y} r={30} fill="transparent" />
              <circle
                cx={p.x}
                cy={p.y}
                r={drag?.kind === 'corner' && drag.idx === i ? 8 : 13}
                fill={drag?.kind === 'corner' && drag.idx === i ? '#22c55e' : 'rgba(10,10,10,0.6)'}
                stroke="#22c55e"
                strokeWidth={3}
              />
            </g>
          ))}
        </svg>
      )}
      {/* Loupe */}
      <div
        className={`pointer-events-none absolute top-3 overflow-hidden rounded-full shadow-2xl ring-4 ring-white/90 transition-opacity ${
          drag ? 'opacity-100' : 'opacity-0'
        }`}
        style={{ width: LOUPE, height: LOUPE, [loupeRight ? 'right' : 'left']: 12 }}
      >
        <canvas ref={loupeRef} style={{ width: LOUPE, height: LOUPE }} />
      </div>
    </div>
  );
}

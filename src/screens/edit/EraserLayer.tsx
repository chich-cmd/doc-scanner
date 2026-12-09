import { useRef } from 'react';
import type { Point, Stroke } from '../../types';
import { drawStrokePath } from '../../cv/pipeline';

interface Props {
  /** Displayed size (CSS px) of the preview image this layer covers. */
  width: number;
  height: number;
  brushPx: number; // brush diameter in CSS px
  onStroke: (s: Stroke) => void;
}

/** Captures whiteout brush strokes; coordinates are normalized to the image. */
export function EraserLayer({ width, height, brushPx, onStroke }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pts = useRef<Point[]>([]);
  const active = useRef<number | null>(null);

  const local = (e: React.PointerEvent): Point => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const redraw = () => {
    const c = ref.current!;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(width * dpr)) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!pts.current.length) return;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    drawStrokePath(ctx, pts.current, brushPx);
  };

  return (
    <canvas
      ref={ref}
      className="absolute inset-0 touch-none"
      style={{ width, height }}
      onPointerDown={(e) => {
        if (active.current !== null) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        active.current = e.pointerId;
        pts.current = [local(e)];
        redraw();
      }}
      onPointerMove={(e) => {
        if (e.pointerId !== active.current) return;
        const p = local(e);
        const last = pts.current[pts.current.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) < 2) return;
        pts.current.push(p);
        redraw();
      }}
      onPointerUp={(e) => {
        if (e.pointerId !== active.current) return;
        active.current = null;
        const L = Math.max(width, height);
        const stroke: Stroke = {
          size: brushPx / L,
          points: pts.current.map((p) => ({
            x: Math.min(1, Math.max(0, p.x / width)),
            y: Math.min(1, Math.max(0, p.y / height)),
          })),
        };
        pts.current = [];
        onStroke(stroke);
        // keep the white feedback until the re-rendered preview arrives
        setTimeout(redraw, 250);
      }}
      onPointerCancel={() => {
        active.current = null;
        pts.current = [];
        redraw();
      }}
    />
  );
}

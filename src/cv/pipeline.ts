import { MatGuard, type CV } from '../lib/opencv';
import type { PageEdit, Quad, Stroke } from '../types';
import { warpPerspective } from './perspectiveWarp';
import { applyFilter, brightnessContrast, rotate } from './filters';
import { colorDropout } from './colorDropout';
import { scaleQuad } from './edgeDetection';

export interface RawImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Pure OpenCV part of the pipeline (no DOM): RGBA in → RGBA out.
 * warp → color dropout → scan filter → brightness/contrast → rotation.
 * `sourceScale` maps original-image corner coordinates onto `src`.
 */
export function renderCore(cv: CV, src: RawImage, edit: PageEdit, sourceScale: number, maxOut: number): RawImage {
  const g = new MatGuard();
  try {
    const rgba = g.track(cv.matFromImageData(src));
    const rgb = g.track(new cv.Mat());
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
    rgba.delete();

    const quad: Quad = scaleQuad(edit.corners, sourceScale);
    let cur = g.track(warpPerspective(cv, rgb, quad, maxOut));
    rgb.delete();

    if (edit.colorDropout) colorDropout(cv, cur);
    applyFilter(cv, cur, edit.filter);
    brightnessContrast(cur, edit.brightness, edit.contrast);

    const rot = rotate(cv, cur, edit.rotation);
    if (rot) {
      g.track(rot);
      cur = rot;
    }
    const out = g.track(new cv.Mat());
    cv.cvtColor(cur, out, cv.COLOR_RGB2RGBA);
    // Copy out of the wasm heap before the Mat is freed.
    return { data: new Uint8ClampedArray(out.data), width: out.cols, height: out.rows };
  } finally {
    g.release();
  }
}

/* ------------------------------------------------------------------ */
/* Whiteout strokes (canvas based)                                     */
/* ------------------------------------------------------------------ */

/** Samples the local paper color around a stroke: brightest half of the
 *  pixels on the border of the stroke's padded bounding box. */
export function samplePaperColor(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  pad: number,
): string {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const ax = Math.max(0, Math.floor(x0 - pad));
  const ay = Math.max(0, Math.floor(y0 - pad));
  const bx = Math.min(W - 1, Math.ceil(x1 + pad));
  const by = Math.min(H - 1, Math.ceil(y1 + pad));
  const w = bx - ax + 1;
  const h = by - ay + 1;
  if (w <= 0 || h <= 0) return '#ffffff';
  const d = ctx.getImageData(ax, ay, w, h).data;
  const samples: [number, number, number, number][] = [];
  const push = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    samples.push([0.299 * r + 0.587 * gg + 0.114 * b, r, gg, b]);
  };
  const step = Math.max(1, Math.floor((w + h) / 200));
  for (let x = 0; x < w; x += step) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y += step) {
    push(0, y);
    push(w - 1, y);
  }
  samples.sort((a, b) => b[0] - a[0]);
  const top = samples.slice(0, Math.max(1, Math.ceil(samples.length / 2)));
  const avg = top.reduce((s, v) => [s[0] + v[1], s[1] + v[2], s[2] + v[3]], [0, 0, 0]);
  const n = top.length;
  return `rgb(${Math.round(avg[0] / n)},${Math.round(avg[1] / n)},${Math.round(avg[2] / n)})`;
}

export function drawStrokePath(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], width: number) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) ctx.lineTo(pts[0].x + 0.01, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}

/** Paints whiteout strokes onto a canvas using auto-sampled paper colors. */
export function applyStrokes(canvas: HTMLCanvasElement, strokes: Stroke[]) {
  if (!strokes.length) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const W = canvas.width;
  const H = canvas.height;
  const L = Math.max(W, H);
  for (const s of strokes) {
    if (!s.points.length) continue;
    const pts = s.points.map((p) => ({ x: p.x * W, y: p.y * H }));
    const width = Math.max(1, s.size * L);
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const color = samplePaperColor(
      ctx,
      Math.min(...xs) - width / 2,
      Math.min(...ys) - width / 2,
      Math.max(...xs) + width / 2,
      Math.max(...ys) + width / 2,
      Math.max(4, width * 0.6),
    );
    ctx.strokeStyle = color;
    // A soft halo first, then the solid core → blends into the paper.
    ctx.globalAlpha = 0.5;
    drawStrokePath(ctx, pts, width * 1.15);
    ctx.globalAlpha = 1;
    drawStrokePath(ctx, pts, width);
  }
}

/** Rotates normalized stroke coordinates together with the page. */
export function rotateStrokes(strokes: Stroke[], delta: 90 | -90): Stroke[] {
  return strokes.map((s) => ({
    size: s.size,
    points: s.points.map((p) => (delta === 90 ? { x: 1 - p.y, y: p.x } : { x: p.y, y: 1 - p.x })),
  }));
}

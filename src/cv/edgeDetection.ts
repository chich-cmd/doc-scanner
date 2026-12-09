import { MatGuard, type CV } from '../lib/opencv';
import type { Point, Quad } from '../types';

/** Orders 4 arbitrary points as TL, TR, BR, BL. */
export function orderQuad(pts: Point[]): Quad {
  const bySum = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const byDiff = [...pts].sort((a, b) => a.y - a.x - (b.y - b.x));
  const tl = bySum[0];
  const br = bySum[3];
  const tr = byDiff[0];
  const bl = byDiff[3];
  // Degenerate (e.g. strongly rotated) input: fall back to angular ordering.
  const uniq = new Set([tl, tr, br, bl]);
  if (uniq.size === 4) return [tl, tr, br, bl];
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  const ang = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  ); // starts near -PI (left), clockwise in screen space
  // rotate so that the point with minimal x+y is first
  let k = 0;
  ang.forEach((p, i) => {
    if (p.x + p.y < ang[k].x + ang[k].y) k = i;
  });
  const r = [...ang.slice(k), ...ang.slice(0, k)];
  return [r[0], r[1], r[2], r[3]];
}

export function polygonArea(q: Point[]) {
  let a = 0;
  for (let i = 0; i < q.length; i++) {
    const p = q[i];
    const n = q[(i + 1) % q.length];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

export function isConvexQuad(q: Quad) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross === 0) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Default crop when detection fails: 10% inset from the image border. */
export function defaultQuad(w: number, h: number, inset = 0.1): Quad {
  const dx = w * inset;
  const dy = h * inset;
  return [
    { x: dx, y: dy },
    { x: w - dx, y: dy },
    { x: w - dx, y: h - dy },
    { x: dx, y: h - dy },
  ];
}

export function fullQuad(w: number, h: number): Quad {
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

export function scaleQuad(q: Quad, s: number): Quad {
  return q.map((p) => ({ x: p.x * s, y: p.y * s })) as Quad;
}

function largestQuadFromEdges(cv: CV, edges: CV, minArea: number, g: MatGuard): Quad | null {
  const contours = g.track(new cv.MatVector());
  const hierarchy = g.track(new cv.Mat());
  cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
  let best: Quad | null = null;
  let bestArea = minArea;
  const n = contours.size();
  for (let i = 0; i < n; i++) {
    const cnt = contours.get(i);
    const hull = new cv.Mat();
    const approx = new cv.Mat();
    try {
      const area = cv.contourArea(cnt);
      if (area < bestArea * 0.5) continue; // cheap reject
      cv.convexHull(cnt, hull, false, true);
      const peri = cv.arcLength(hull, true);
      for (const eps of [0.02, 0.03, 0.045, 0.06]) {
        cv.approxPolyDP(hull, approx, eps * peri, true);
        if (approx.rows === 4) break;
      }
      if (approx.rows !== 4) continue;
      const pts: Point[] = [];
      for (let k = 0; k < 4; k++) pts.push({ x: approx.data32S[k * 2], y: approx.data32S[k * 2 + 1] });
      const q = orderQuad(pts);
      const a = polygonArea(q);
      if (a > bestArea && isConvexQuad(q)) {
        bestArea = a;
        best = q;
      }
    } finally {
      cnt.delete();
      hull.delete();
      approx.delete();
    }
  }
  return best;
}

/**
 * Finds the largest document-like quadrilateral in an RGBA/RGB/gray Mat.
 * Works on a downscaled copy (long side ~ `workSize`) for speed; returns
 * corners in the input Mat's coordinates, or null when nothing plausible.
 */
export function detectDocument(cv: CV, src: CV, workSize = 480, minAreaRatio = 0.12): Quad | null {
  const g = new MatGuard();
  try {
    const scale = Math.min(1, workSize / Math.max(src.cols, src.rows));
    const small = g.track(new cv.Mat());
    if (scale < 1) cv.resize(src, small, new cv.Size(Math.round(src.cols * scale), Math.round(src.rows * scale)), 0, 0, cv.INTER_AREA);
    else src.copyTo(small);

    const gray = g.track(new cv.Mat());
    const ch = small.channels();
    if (ch === 4) cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
    else if (ch === 3) cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
    else small.copyTo(gray);

    const blur = g.track(new cv.Mat());
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    // Close small gaps (text, glare) so the page reads as one bright blob.
    const kernel = g.track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
    const closed = g.track(new cv.Mat());
    cv.morphologyEx(blur, closed, cv.MORPH_CLOSE, kernel, new cv.Point(-1, -1), 2);

    const minArea = small.cols * small.rows * minAreaRatio;
    const edges = g.track(new cv.Mat());
    let quad: Quad | null = null;

    // Strategy 1: Canny edges (dilated to connect broken borders).
    for (const [lo, hi] of [
      [40, 120],
      [20, 70],
      [75, 200],
    ]) {
      cv.Canny(closed, edges, lo, hi);
      cv.dilate(edges, edges, kernel, new cv.Point(-1, -1), 1);
      quad = largestQuadFromEdges(cv, edges, minArea, g);
      if (quad) break;
    }
    // Strategy 2: Otsu binarization (bright paper on darker background).
    if (!quad) {
      cv.threshold(closed, edges, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      quad = largestQuadFromEdges(cv, edges, minArea, g);
    }
    if (!quad) return null;
    // Edges were dilated, so the contour sits on the outside of the border:
    // pull corners ~0.8% towards the centre to avoid a strip of background.
    const cx = quad.reduce((s, p) => s + p.x, 0) / 4;
    const cy = quad.reduce((s, p) => s + p.y, 0) / 4;
    const k = 0.008;
    const inset = quad.map((p) => ({ x: p.x + (cx - p.x) * k * 2, y: p.y + (cy - p.y) * k * 2 })) as Quad;
    return scaleQuad(inset, 1 / scale);
  } finally {
    g.release();
  }
}

/** Convenience: detect directly from ImageData (RGBA). */
export function detectFromImageData(cv: CV, img: ImageData, workSize = 480, minAreaRatio = 0.12): Quad | null {
  const g = new MatGuard();
  try {
    const m = g.track(cv.matFromImageData(img));
    return detectDocument(cv, m, workSize, minAreaRatio);
  } finally {
    g.release();
  }
}

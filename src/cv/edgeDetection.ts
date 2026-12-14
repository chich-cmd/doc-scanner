import { MatGuard, type CV } from '../lib/opencv';
import type { Point, Quad } from '../types';
import { warpedSize } from './perspectiveWarp';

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

/** Interior angles of a quad in degrees. */
function quadAngles(q: Quad) {
  return q.map((p, i) => {
    const a = q[(i + 3) % 4];
    const b = q[(i + 1) % 4];
    const v1 = { x: a.x - p.x, y: a.y - p.y };
    const v2 = { x: b.x - p.x, y: b.y - p.y };
    const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1);
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  });
}

/** A photographed sheet: convex, no extreme angles, sane side ratio. */
function plausibleQuad(q: Quad) {
  if (!isConvexQuad(q)) return false;
  if (quadAngles(q).some((a) => a < 40 || a > 140)) return false;
  const d = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const w = (d(q[0], q[1]) + d(q[3], q[2])) / 2;
  const h = (d(q[0], q[3]) + d(q[1], q[2])) / 2;
  const r = Math.max(w, h) / Math.max(1, Math.min(w, h));
  return r < 4;
}

/** Hull → 4 points: Douglas-Peucker with growing epsilon, optionally
 *  falling back to the 4 extreme points (for blobs clipped by the frame). */
function hullToQuad(cv: CV, hull: CV, allowExtreme: boolean): Quad | null {
  const approx = new cv.Mat();
  try {
    const peri = cv.arcLength(hull, true);
    let poly: Point[] | null = null; // last 5..8-gon seen
    for (const eps of [0.02, 0.03, 0.045, 0.06, 0.08, 0.1]) {
      cv.approxPolyDP(hull, approx, eps * peri, true);
      const pts: Point[] = [];
      for (let k = 0; k < approx.rows; k++) pts.push({ x: approx.data32S[k * 2], y: approx.data32S[k * 2 + 1] });
      if (pts.length === 4) return orderQuad(pts);
      if (pts.length < 4) break;
      if (pts.length <= 8) poly = pts;
    }
    if (!allowExtreme) return null;
    // A sheet clipped by a frame corner shows up as a pentagon (or more):
    // keep the 4 vertices that preserve the most area.
    if (poly) {
      let best: Point[] | null = null;
      let bestA = 0;
      const n = poly.length;
      for (let a = 0; a < n; a++)
        for (let b = a + 1; b < n; b++)
          for (let c = b + 1; c < n; c++)
            for (let d = c + 1; d < n; d++) {
              const sub = [poly[a], poly[b], poly[c], poly[d]];
              const ar = polygonArea(sub);
              if (ar > bestA) {
                bestA = ar;
                best = sub;
              }
            }
      if (best) return orderQuad(best);
    }
    const n = hull.rows;
    if (n < 4) return null;
    let tl = 0, tr = 0, br = 0, bl = 0;
    const P = (i: number) => ({ x: hull.data32S[i * 2], y: hull.data32S[i * 2 + 1] });
    for (let i = 1; i < n; i++) {
      const p = P(i);
      if (p.x + p.y < P(tl).x + P(tl).y) tl = i;
      if (p.x + p.y > P(br).x + P(br).y) br = i;
      if (p.x - p.y > P(tr).x - P(tr).y) tr = i;
      if (p.x - p.y < P(bl).x - P(bl).y) bl = i;
    }
    if (new Set([tl, tr, br, bl]).size < 4) return null;
    return [P(tl), P(tr), P(br), P(bl)];
  } finally {
    approx.delete();
  }
}

interface Candidate {
  quad: Quad;
  area: number;
}

/** Collects every plausible document quad from a binary image. */
/** Quads assembled from long straight edge segments: catches outlines whose
 *  contour is broken (blurred corner, page joined to its neighbour). */
function lineQuads(cv: CV, edges: CV, W: number, H: number, minArea: number, out: Candidate[]) {
  const lines = new cv.Mat();
  try {
    const minLen = Math.round(Math.min(W, H) * 0.22);
    cv.HoughLinesP(edges, lines, 1, Math.PI / 180, Math.round(minLen * 0.6), minLen, 6);
    type L = { a: Point; b: Point; len: number; th: number; rho: number };
    const hs: L[] = [];
    const vs: L[] = [];
    const d = lines.data32S as Int32Array;
    // output layout differs between builds (N×1 or 1×N of Vec4i)
    for (let i = 0; i < d.length / 4; i++) {
      const a = { x: d[i * 4], y: d[i * 4 + 1] };
      const b = { x: d[i * 4 + 2], y: d[i * 4 + 3] };
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      // normal form: x cos th + y sin th = rho
      let th = Math.atan2(dx, -dy);
      if (th < 0) th += Math.PI;
      const rho = a.x * Math.cos(th) + a.y * Math.sin(th);
      const l = { a, b, len, th, rho };
      (Math.abs(dx) >= Math.abs(dy) ? hs : vs).push(l);
    }
    const dedupe = (ls: L[]) => {
      ls.sort((p, q) => q.len - p.len);
      const keep: L[] = [];
      for (const l of ls) {
        if (keep.some((k) => Math.abs(k.th - l.th) < 0.07 && Math.abs(k.rho - l.rho) < 6)) continue;
        keep.push(l);
        if (keep.length >= 10) break;
      }
      return keep;
    };
    const H2 = dedupe(hs);
    const V2 = dedupe(vs);
    const cross = (p: L, q: L): Point | null => {
      const x1 = p.a.x, y1 = p.a.y, x2 = p.b.x, y2 = p.b.y;
      const x3 = q.a.x, y3 = q.a.y, x4 = q.b.x, y4 = q.b.y;
      const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
      if (Math.abs(den) < 1e-6) return null;
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
      return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
    };
    const inFrame = (p: Point) => p.x > -W * 0.02 && p.x < W * 1.02 && p.y > -H * 0.02 && p.y < H * 1.02;
    for (let i = 0; i < H2.length; i++)
      for (let j = i + 1; j < H2.length; j++)
        for (let k = 0; k < V2.length; k++)
          for (let m = k + 1; m < V2.length; m++) {
            const pts = [cross(H2[i], V2[k]), cross(H2[i], V2[m]), cross(H2[j], V2[m]), cross(H2[j], V2[k])];
            if (pts.some((p) => !p || !inFrame(p))) continue;
            const q = orderQuad(
              (pts as Point[]).map((p) => ({ x: Math.min(W - 1, Math.max(0, p.x)), y: Math.min(H - 1, Math.max(0, p.y)) })),
            );
            if (!plausibleQuad(q)) continue;
            const area = polygonArea(q);
            if (area >= minArea) out.push({ quad: q, area });
          }
  } finally {
    lines.delete();
  }
}

function collectQuads(
  cv: CV,
  bin: CV,
  minArea: number,
  mode: CV,
  allowExtreme: boolean,
  out: Candidate[],
) {
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.findContours(bin, contours, hierarchy, mode, cv.CHAIN_APPROX_SIMPLE);
    const n = contours.size();
    for (let i = 0; i < n; i++) {
      const cnt = contours.get(i);
      const hull = new cv.Mat();
      try {
        if (cv.contourArea(cnt) < minArea * 0.6 && !allowExtreme) continue;
        cv.convexHull(cnt, hull, false, true);
        const hullArea = cv.contourArea(hull);
        if (hullArea < minArea) continue;
        const q = hullToQuad(cv, hull, allowExtreme);
        if (!q || !plausibleQuad(q)) continue;
        const area = polygonArea(q);
        // The quad must actually describe the shape (no wild over/undershoot).
        const fit = hullArea / area;
        if (area < minArea || fit < 0.85 || fit > 1.18) continue;
        out.push({ quad: q, area });
      } finally {
        cnt.delete();
        hull.delete();
      }
    }
  } finally {
    contours.delete();
    hierarchy.delete();
  }
}

/**
 * How well a quad's sides sit on a real brightness boundary: for points along
 * each side, compares the blurred intensity just inside vs just outside.
 * Sides lying on the image border (sheet cut off by the frame) are skipped.
 * Returns the mean support of the checked sides (0..1), or -1 when fewer than
 * two sides could be checked.
 */
function isFrameCorner(p: Point, W: number, H: number) {
  const m = 4;
  return (p.x <= m || p.x >= W - 1 - m) && (p.y <= m || p.y >= H - 1 - m);
}

function pointInQuad(q: Quad, p: Point): boolean {
  let sgn = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    if (c === 0) continue;
    if (sgn === 0) sgn = c;
    else if (c !== sgn) return false;
  }
  return true;
}

/** Set by edgeSupport: the score was reached by ignoring one weak side along
 *  which the paper continues (the fold of an open book). */
let lastWeakGutter = false;

function edgeSupport(gray: Uint8Array, W: number, H: number, q: Quad, sign = 1): number {
  lastWeakGutter = false;
  const okT = sign > 0 ? 7 : 25;
  const strongT = sign > 0 ? 20 : 45;
  const sideCont: boolean[] = [];
  const cx = q.reduce((s, p) => s + p.x, 0) / 4;
  const cy = q.reduce((s, p) => s + p.y, 0) / 4;
  const at = (x: number, y: number) => {
    const xi = Math.min(W - 1, Math.max(0, Math.round(x)));
    const yi = Math.min(H - 1, Math.max(0, Math.round(y)));
    return gray[yi * W + xi];
  };
  const m = 3; // px
  const onBorder = (a: Point, b: Point) =>
    (a.x <= m && b.x <= m) || (a.y <= m && b.y <= m) || (a.x >= W - 1 - m && b.x >= W - 1 - m) || (a.y >= H - 1 - m && b.y >= H - 1 - m);
  let sum = 0;
  let sides = 0;
  let minSide = 1;
  const sideOk: number[] = [];
  const sideStrong: number[] = [];
  // Typical paper brightness inside the quad.
  const interior: number[] = [];
  for (let u = 1; u < 10; u++)
    for (let v = 1; v < 10; v++) {
      const U = u / 10;
      const V = v / 10;
      const x = (1 - V) * ((1 - U) * q[0].x + U * q[1].x) + V * ((1 - U) * q[3].x + U * q[2].x);
      const y = (1 - V) * ((1 - U) * q[0].y + U * q[1].y) + V * ((1 - U) * q[3].y + U * q[2].y);
      interior.push(at(x, y));
    }
  interior.sort((p, r) => p - r);
  const paperLevel = interior[Math.floor(interior.length * 0.75)];
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    if (onBorder(a, b)) {
      // A sheet clipped by the picture: what touches the frame must be paper
      // too (not a hand or the desk running out of view).
      if (sign > 0) {
        let n = 0;
        let bright = 0;
        for (let k = 1; k < 16; k++) {
          const t = k / 16;
          const x = a.x + (b.x - a.x) * t;
          const y = a.y + (b.y - a.y) * t;
          const xi = x <= m ? 5 : x >= W - 1 - m ? W - 6 : x;
          const yi = y <= m ? 5 : y >= H - 1 - m ? H - 6 : y;
          n++;
          if (at(xi, yi) >= paperLevel - 35) bright++;
        }
        if (bright < n * 0.6) return 0;
      }
      continue;
    }
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 8) continue;
    let nx = -(b.y - a.y) / len;
    let ny = (b.x - a.x) / len;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    if (nx * (cx - mx) + ny * (cy - my) < 0) {
      nx = -nx;
      ny = -ny;
    } // n points inwards
    // A side ending in a frame corner usually comes from a sheet clipped by
    // the picture: its 4-point approximation drifts near that corner, so only
    // check the half away from the corner, with a wider search window.
    const aCorner = isFrameCorner(a, W, H);
    const bCorner = isFrameCorner(b, W, H);
    if (aCorner && bCorner) continue;
    const t0 = bCorner ? 0 : aCorner ? 0.5 : 0;
    const t1 = bCorner ? 0.5 : 1;
    const win = aCorner || bCorner ? 8 : 2;
    const N = 32;
    let ok = 0;
    let strong = 0;
    let used = 0;
    for (let k = 2; k < N - 1; k++) {
      const t = k / N;
      if (t < t0 || t > t1) continue;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      // ignore samples on the frame (clipped sheets)
      if (x < m || y < m || x > W - 1 - m || y > H - 1 - m) continue;
      used++;
      // Paper is brighter than what surrounds it: signed contrast, searched
      // within a small window across the side.
      let best = -255;
      for (let o = -win; o <= win; o += 2) {
        const px = x + nx * o;
        const py = y + ny * o;
        for (const d of [2, 3, 5]) {
          const inside = at(px + nx * d, py + ny * d);
          const outside = at(px - nx * d, py - ny * d);
          best = Math.max(best, sign * (inside - outside));
        }
      }
      if (best >= okT) ok++;
      if (best >= strongT) strong++;
    }
    if (used < (N * (t1 - t0)) / 3) continue;
    // Does bright paper simply continue across this side (book fold)?
    let ins = 0;
    let outs = 0;
    for (let k = 1; k <= 8; k++) {
      const t = t0 + ((t1 - t0) * k) / 9;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      ins += at(x + nx * 10, y + ny * 10);
      outs += at(x - nx * 10, y - ny * 10);
    }
    ins /= 8;
    outs /= 8;
    sideCont.push(Math.abs(ins - outs) < 22 && ins > 110 && outs > 110);
    sideOk.push(ok / used);
    sideStrong.push(strong / used);
    sides++;
  }
  // Open book: one side may run along the fold, where the neighbouring page
  // continues the paper and there is no contrast. Ignore that single side.
  if (sign > 0 && sides >= 3) {
    const weak = sideOk.map((v, i) => (v < 0.45 ? i : -1)).filter((i) => i >= 0);
    if (weak.length === 1 && sideCont[weak[0]]) {
      sideOk.splice(weak[0], 1);
      sideStrong.splice(weak[0], 1);
      sides--;
      lastWeakGutter = true;
    }
  }
  if (sides < 2) return -1;
  // A dark object (book cover) must be fully in view: all four sides checked.
  if (sign < 0 && sides < 4) return -1;
  // With only two visible sides (sheet runs off two frame edges) a pair of
  // background lines could fake it, so demand a strong paper/desk contrast.
  const sup = sides >= 3 ? sideOk : sideStrong;
  for (const v of sup) {
    minSide = Math.min(minSide, v);
    sum += v;
  }
  // Every visible side must sit on a boundary (kills quads that cut across
  // the page or wander into the background).
  return minSide < 0.45 ? 0 : sum / sides;
}

/**
 * Looks for a book gutter in a rectified gray image (rows x cols): a dark
 * valley — wide shading or a thin fold line — that runs through the WHOLE
 * height, including the top and bottom margins (printed table rules stop at
 * the margins, so they are not mistaken for a fold). Returns the column
 * fraction (0..1) or null.
 */
export function findGutter(d: Uint8Array, cols: number, rows: number, thin = true): number | null {
  const prof = (ya: number, yb: number, r: number) => {
    const p = new Float32Array(cols);
    for (let y = ya; y < yb; y++) for (let x = 0; x < cols; x++) p[x] += d[y * cols + x];
    for (let x = 0; x < cols; x++) p[x] /= Math.max(1, yb - ya);
    if (r <= 0) return p;
    const s = new Float32Array(cols);
    for (let x = 0; x < cols; x++) {
      let acc = 0;
      let n = 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        if (xx >= 0 && xx < cols) {
          acc += p[xx];
          n++;
        }
      }
      s[x] = acc / n;
    }
    return s;
  };
  // thin=false only accepts wide shading (used across text lines, where
  // every text line would otherwise look like a thin fold).
  const near = thin ? Math.max(3, Math.round(cols * 0.015)) : Math.round(cols * 0.05);
  const far = thin ? Math.round(cols * 0.06) : Math.round(cols * 0.12);
  const smooth = thin ? 1 : Math.max(3, Math.round(cols / 40));
  const minWhole = thin ? 8 : 18;
  const minBand = thin ? 6 : 10;
  const depthAt = (p: Float32Array, c: number) => {
    let l = 0;
    let r = 0;
    for (let k = near; k <= far; k++) {
      l += p[Math.max(0, c - k)];
      r += p[Math.min(cols - 1, c + k)];
    }
    const n = far - near + 1;
    return Math.min(l / n, r / n) - p[c];
  };
  const whole = prof(Math.floor(rows * 0.1), Math.ceil(rows * 0.9), smooth);
  // candidate columns: local maxima of valley depth
  const cand: { c: number; d: number }[] = [];
  for (let c = Math.round(cols * 0.08); c <= Math.round(cols * 0.92); c++) {
    const dd = depthAt(whole, c);
    if (dd >= minWhole && dd >= depthAt(whole, c - 1) && dd >= depthAt(whole, c + 1)) cand.push({ c, d: dd });
  }
  cand.sort((a, b) => b.d - a.d);
  const bands = 12;
  const y0 = rows * 0.02;
  const bh = (rows * 0.96) / bands;
  let best: { c: number; hits: number; d: number } | null = null;
  for (const { c, d: dd } of cand.slice(0, 6)) {
    let hits = 0;
    let first = false;
    let last = false;
    for (let b = 0; b < bands; b++) {
      const p = prof(Math.round(y0 + b * bh), Math.round(y0 + (b + 1) * bh), smooth);
      let dmax = -255;
      for (let x = c - near; x <= c + near; x++) if (x >= 0 && x < cols) dmax = Math.max(dmax, depthAt(p, x));
      if (dmax >= minBand) {
        hits++;
        if (b <= 1) first = true;
        if (b >= bands - 2) last = true;
      }
    }
    if (hits >= bands - 2 && first && last && (!best || hits > best.hits || (hits === best.hits && dd > best.d))) {
      best = { c, hits, d: dd };
    }
  }
  return best ? best.c / cols : null;
}

/**
 * Second gutter cue that survives even when the fold line itself is faint: a
 * wide blank band running the full height between two blocks of text (the
 * inner margins of two facing pages). Returns the split column fraction
 * (darkest column inside the band) or null.
 */
export function findGap(d: Uint8Array, cols: number, rows: number): { f: number; w: number } | null {
  const y0 = Math.floor(rows * 0.08);
  const y1 = Math.ceil(rows * 0.92);
  const vals: number[] = [];
  for (let y = y0; y < y1; y += 3) for (let x = 0; x < cols; x += 3) vals.push(d[y * cols + x]);
  vals.sort((a, b) => a - b);
  const paper = vals[Math.floor(vals.length * 0.9)] ?? 255;
  const inkT = paper - Math.max(45, paper * 0.25);
  const ink = new Float32Array(cols);
  const mean = new Float32Array(cols);
  for (let x = 0; x < cols; x++) {
    let n = 0;
    let s = 0;
    for (let y = y0; y < y1; y++) {
      const v = d[y * cols + x];
      if (v < inkT) n++;
      s += v;
    }
    ink[x] = n / (y1 - y0);
    mean[x] = s / (y1 - y0);
  }
  const blank = (x: number) => ink[x] < 0.004;
  const minW = Math.round(cols * 0.05);
  const maxW = Math.round(cols * 0.28);
  const side = Math.round(cols * 0.12);
  let best: { c: number; w: number } | null = null;
  let x = Math.round(cols * 0.1);
  while (x < cols * 0.9) {
    if (!blank(x)) {
      x++;
      continue;
    }
    let e = x;
    while (e < cols && blank(e)) e++;
    const w = e - x;
    if (w >= minW && w <= maxW) {
      // Real text on both sides: many inked columns, not a single rule line.
      let l = 0;
      let r = 0;
      for (let k = 1; k <= side; k++) {
        if (ink[Math.max(0, x - k)] > 0.02) l++;
        if (ink[Math.min(cols - 1, e - 1 + k)] > 0.02) r++;
      }
      if (l >= side * 0.3 && r >= side * 0.3 && (!best || w > best.w)) {
        let c = x;
        for (let k = x; k < e; k++) if (mean[k] < mean[c]) c = k;
        // no visible fold line → split in the middle of the blank band
        if (mean[c] > Math.max(mean[x], mean[e - 1]) - 3) c = Math.round((x + e) / 2);
        best = { c, w };
      }
    }
    x = e + 1;
  }
  return best ? { f: best.c / cols, w: best.w / cols } : null;
}

/** Rectifies `gray` inside quad q to a small image (for page analysis). */
function rectify(cv: CV, gray: CV, q: Quad, g: MatGuard, RW = 240) {
  const { w, h } = warpedSize(q);
  const RH = Math.max(40, Math.round((RW * h) / w));
  const srcPts = g.track(cv.matFromArray(4, 1, cv.CV_32FC2, q.flatMap((p) => [p.x, p.y])));
  const dstPts = g.track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, RW, 0, RW, RH, 0, RH]));
  const M = g.track(cv.getPerspectiveTransform(srcPts, dstPts));
  const Minv = g.track(cv.getPerspectiveTransform(dstPts, srcPts));
  const rect = g.track(new cv.Mat());
  cv.warpPerspective(gray, rect, M, new cv.Size(RW, RH), cv.INTER_AREA, cv.BORDER_REPLICATE, new cv.Scalar());
  const m = Minv.data64F as Float64Array;
  const back = (x: number, y: number): Point => {
    const z = m[6] * x + m[7] * y + m[8];
    return { x: (m[0] * x + m[1] * y + m[2]) / z, y: (m[3] * x + m[4] * y + m[5]) / z };
  };
  return { rect, RW, RH, back };
}

/**
 * Open book handling: if the detected sheet contains a book gutter and the
 * part on one side of it runs into the picture frame (the neighbouring page,
 * partly in view), keep only the fully visible page. With both pages fully
 * visible the whole spread is kept.
 */
type Side = 'top' | 'right' | 'bottom' | 'left';

/** Long near-vertical line spanning (almost) the full height of the rectified
 *  page, away from its outer edges: the edge of a curled facing page. */
function findSlantedFold(cv: CV, rect: CV, RW: number, RH: number, g: MatGuard): { xt: number; xb: number } | null {
  const e = g.track(new cv.Mat());
  cv.Canny(rect, e, 10, 30);
  const lines = g.track(new cv.Mat());
  const minLen = Math.round(RH * 0.35);
  cv.HoughLinesP(e, lines, 1, Math.PI / 180, Math.round(minLen * 0.5), minLen, 12);
  const d = lines.data32S as Int32Array;
  let best: { xt: number; xb: number; len: number } | null = null;
  for (let i = 0; i < d.length / 4; i++) {
    const x1 = d[i * 4], y1 = d[i * 4 + 1], x2 = d[i * 4 + 2], y2 = d[i * 4 + 3];
    const dy = y2 - y1;
    const dx = x2 - x1;
    if (Math.abs(dx) > Math.abs(dy) * 0.45 || dy === 0) continue;
    const len = Math.hypot(dx, dy);
    const xt = x1 - (dx * y1) / dy;
    const xb = x1 + (dx * (RH - y1)) / dy;
    const lo = RW * 0.03;
    const hi = RW * 0.97;
    if (xt < lo || xt > hi || xb < lo || xb > hi) continue;
    if (!best || len > best.len) best = { xt, xb, len };
  }
  return best;
}

function splitAtGutter(cv: CV, gray: CV, q: Quad, isBook = false): { quad: Quad; gutterSide: Side | null } {
  const W = gray.cols;
  const H = gray.rows;
  const g = new MatGuard();
  try {
    const { rect, RW, RH, back } = rectify(cv, gray, q, g);
    const rectT = g.track(new cv.Mat());
    cv.transpose(rect, rectT);
    const touches = (part: Quad) => part.some((p) => p.x <= 4 || p.y <= 4 || p.x >= W - 5 || p.y >= H - 5);
    // a = left/top part, b = right/bottom part. Returns the kept part and the
    // side of it that lies on the gutter.
    //  - one part runs into the frame (neighbouring page partly in view):
    //    keep the other one;
    //  - otherwise (whole spread visible, or both cut) keep the page the user
    //    is aiming at (contains the frame centre), if the fold evidence is
    //    strong enough not to be a column gap.
    const inside = (quad: Quad, x: number, y: number) => {
      let sign = 0;
      for (let i = 0; i < 4; i++) {
        const a = quad[i];
        const b = quad[(i + 1) % 4];
        const c = Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
        if (c === 0) continue;
        if (sign === 0) sign = c;
        else if (c !== sign) return false;
      }
      return true;
    };
    const choose = (a: Quad, b: Quad, aSide: Side, bSide: Side, strong: boolean) => {
      const ta = touches(a);
      const tb = touches(b);
      let keep: Quad | null = ta && !tb ? b : tb && !ta ? a : null;
      if (!keep && strong) {
        if (inside(a, W / 2, H / 2)) keep = a;
        else if (inside(b, W / 2, H / 2)) keep = b;
      }
      if (!keep || polygonArea(keep) < polygonArea(q) * 0.25) return null;
      return { quad: keep, gutterSide: keep === a ? aSide : bSide };
    };
    const line = findGutter(rect.data as Uint8Array, RW, RH);
    const gap = line === null ? findGap(rect.data as Uint8Array, RW, RH) : null;
    const fv = line ?? gap?.f ?? null;
    if (fv !== null) {
      const top = back(fv * RW, 0);
      const bot = back(fv * RW, RH);
      // Lines alone can be table rules: only the wide blank band between two
      // facing pages' text counts as evidence for picking a page without a
      // frame cue.
      const gapAlways = gap ?? findGap(rect.data as Uint8Array, RW, RH);
      const strong = isBook || (gapAlways !== null && gapAlways.w >= 0.07 && gapAlways.f > 0.3 && gapAlways.f < 0.7);
      const r = choose([q[0], top, bot, q[3]], [top, q[1], q[2], bot], 'right', 'left', strong);
      if (r) return r;
    }
    // Curled neighbouring page: its edge crosses this page as a long, slanted
    // line running the whole height. Only looked for when the outline already
    // suggests a book (fold side or neighbour page running off the picture).
    if (isBook || touches(q)) {
      const fold = findSlantedFold(cv, rect, RW, RH, g);
      if (fold) {
        const top = back(fold.xt, 0);
        const bot = back(fold.xb, RH);
        const r = choose([q[0], top, bot, q[3]], [top, q[1], q[2], bot], 'right', 'left', isBook);
        if (r) return r;
      }
    }
    const fh = findGutter(rectT.data as Uint8Array, RH, RW, false);
    if (fh !== null) {
      const left = back(0, fh * RH);
      const right = back(RW, fh * RH);
      const r = choose([q[0], q[1], right, left], [left, right, q[2], q[3]], 'bottom', 'top', true);
      if (r) return r;
    }
    return { quad: q, gutterSide: null };
  } catch (e) {
    console.warn('gutter check failed', e);
    return { quad: q, gutterSide: null };
  } finally {
    g.release();
  }
}

/**
 * Pulls each corner inwards past a dark background strip left along a side
 * (e.g. desk visible above the curved top of a book page). Corners move
 * independently because such strips are usually wedge-shaped.
 */
function tightenToPaper(cv: CV, gray: CV, q: Quad, skip: Side | null): Quad {
  const g = new MatGuard();
  try {
    const { rect, RW, RH, back } = rectify(cv, gray, q, g);
    const d = rect.data as Uint8Array;
    // paper level: bright percentile of the central area
    const vals: number[] = [];
    for (let y = Math.round(RH * 0.3); y < RH * 0.7; y += 2)
      for (let x = Math.round(RW * 0.3); x < RW * 0.7; x += 2) vals.push(d[y * RW + x]);
    vals.sort((a, b) => a - b);
    const paper = vals[Math.floor(vals.length * 0.9)] ?? 255;
    const dark = paper - 45;
    if (dark < 40) return q;
    const maxY = Math.round(RH * 0.12);
    const maxX = Math.round(RW * 0.12);
    // mean of a horizontal run of row y over [xa, xb)
    const rowMean = (y: number, xa: number, xb: number) => {
      let s = 0;
      for (let x = xa; x < xb; x++) s += d[y * RW + x];
      return s / Math.max(1, xb - xa);
    };
    const colMean = (x: number, ya: number, yb: number) => {
      let s = 0;
      for (let y = ya; y < yb; y++) s += d[y * RW + x];
      return s / Math.max(1, yb - ya);
    };
    const third = (n: number) => [0, Math.round(n / 3), Math.round((2 * n) / 3), n];
    const tx = third(RW);
    const ty = third(RH);
    // depth of the dark strip from one side, measured over one third
    const fromTop = (xa: number, xb: number) => {
      let k = 0;
      while (k < maxY && rowMean(k, xa, xb) < dark) k++;
      return k > 0 && k < maxY ? k + 1 : 0;
    };
    const fromBottom = (xa: number, xb: number) => {
      let k = 0;
      while (k < maxY && rowMean(RH - 1 - k, xa, xb) < dark) k++;
      return k > 0 && k < maxY ? k + 1 : 0;
    };
    const fromLeft = (ya: number, yb: number) => {
      let k = 0;
      while (k < maxX && colMean(k, ya, yb) < dark) k++;
      return k > 0 && k < maxX ? k + 1 : 0;
    };
    const fromRight = (ya: number, yb: number) => {
      let k = 0;
      while (k < maxX && colMean(RW - 1 - k, ya, yb) < dark) k++;
      return k > 0 && k < maxX ? k + 1 : 0;
    };
    // The gutter side is never trimmed: the shading there is part of the page.
    const tlY = skip === 'top' ? 0 : fromTop(tx[0], tx[1]);
    const trY = skip === 'top' ? 0 : fromTop(tx[2], tx[3]);
    const blY = skip === 'bottom' ? 0 : fromBottom(tx[0], tx[1]);
    const brY = skip === 'bottom' ? 0 : fromBottom(tx[2], tx[3]);
    const tlX = skip === 'left' ? 0 : fromLeft(ty[0], ty[1]);
    const blX = skip === 'left' ? 0 : fromLeft(ty[2], ty[3]);
    const trX = skip === 'right' ? 0 : fromRight(ty[0], ty[1]);
    const brX = skip === 'right' ? 0 : fromRight(ty[2], ty[3]);
    if (!tlY && !trY && !blY && !brY && !tlX && !blX && !trX && !brX) return q;
    return [back(tlX, tlY), back(RW - trX, trY), back(RW - brX, RH - brY), back(blX, RH - blY)];
  } catch (e) {
    console.warn('tighten failed', e);
    return q;
  } finally {
    g.release();
  }
}

/**
 * Finds the document (the sheet of paper, not boxes printed on it) in an
 * RGBA/RGB/gray Mat. Candidates from several strategies are pooled and the
 * LARGEST plausible quad wins — the sheet always encloses any printed table
 * or text block, so "largest" means "outer paper edge".
 *   1. Canny on blurred gray at several thresholds (strong → faint edges)
 *   2. Canny on a histogram-equalized image (low-contrast desks)
 *   3. Brightness segmentation (paper = bright blob), also finds sheets that
 *      run off the frame because the blob is closed by the image border.
 * Returns corners in input coordinates, or null when nothing plausible.
 */
export function detectDocument(cv: CV, src: CV, workSize = 480, minAreaRatio = 0.12): Quad | null {
  const g = new MatGuard();
  try {
    const scale = Math.min(1, workSize / Math.max(src.cols, src.rows));
    const small = g.track(new cv.Mat());
    if (scale < 1) cv.resize(src, small, new cv.Size(Math.round(src.cols * scale), Math.round(src.rows * scale)), 0, 0, cv.INTER_AREA);
    else src.copyTo(small);
    const W = small.cols;
    const H = small.rows;

    const gray = g.track(new cv.Mat());
    const ch = small.channels();
    if (ch === 4) cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
    else if (ch === 3) cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
    else small.copyTo(gray);

    const blur = g.track(new cv.Mat());
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    const eq = g.track(new cv.Mat());
    cv.equalizeHist(blur, eq);
    cv.GaussianBlur(eq, eq, new cv.Size(5, 5), 0);

    const minArea = W * H * minAreaRatio;
    const k3 = g.track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    const edges = g.track(new cv.Mat());
    const cands: Candidate[] = [];

    // 1 + 2: edge maps
    const edgeRuns: [CV, number, number][] = [
      [blur, 75, 200],
      [blur, 40, 120],
      [blur, 20, 60],
      [blur, 10, 30],
      [eq, 50, 150],
      [eq, 25, 80],
    ];
    const white = new cv.Scalar(255);
    for (const [img, lo, hi] of edgeRuns) {
      cv.Canny(img, edges, lo, hi);
      if (img === blur && (lo === 40 || lo === 20)) lineQuads(cv, edges, W, H, minArea, cands);
      cv.dilate(edges, edges, k3, new cv.Point(-1, -1), 1);
      collectQuads(cv, edges, minArea, cv.RETR_LIST, false, cands);
      // Same edges closed by the frame: a sheet running off the picture
      // becomes a closed (clipped) shape.
      cv.rectangle(edges, new cv.Point(0, 0), new cv.Point(W - 1, H - 1), white, 1);
      collectQuads(cv, edges, minArea, cv.RETR_LIST, true, cands);
    }

    // 3: bright-paper segmentation (Otsu), text/table lines filled by closing.
    const bin = g.track(new cv.Mat());
    const kBig = g.track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(Math.max(9, Math.round(W / 25)), Math.max(9, Math.round(W / 25)))));
    for (const img of [blur, eq]) {
      cv.threshold(img, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, kBig);
      cv.morphologyEx(bin, bin, cv.MORPH_OPEN, k3, new cv.Point(-1, -1), 2);
      collectQuads(cv, bin, minArea, cv.RETR_EXTERNAL, true, cands);
    }

    if (!cands.length) return null;
    // Verify each candidate against the image: its sides must lie on real
    // brightness boundaries (paper brighter than its surroundings).
    const gdata = blur.data as Uint8Array;
    const frame = W * H;
    const scored = cands
      .map((c) => {
        let light = edgeSupport(gdata, W, H, c.quad);
        const book = lastWeakGutter;
        if (book) light *= 0.9;
        // Dark documents (book covers) on a lighter surface: opposite polarity.
        const dark = edgeSupport(gdata, W, H, c.quad, -1) * 0.9;
        return { ...c, s: Math.max(light, dark), dark: dark > light, book: book && light >= dark };
      })
      .filter((c) => c.s >= 0.6 && c.area < frame * 0.97);
    if (!scored.length) return null;
    // Bigger is better (the sheet encloses printed boxes), but a weakly
    // supported outline is heavily penalized. People aim the document at the
    // middle of the screen: an outline away from the centre (a pillow, the
    // desk edge) is heavily penalized.
    const centre = { x: W / 2, y: H / 2 };
    const value = (c: { area: number; s: number; quad: Quad }) =>
      c.area * c.s ** 4 * (pointInQuad(c.quad, centre) ? 1 : 0.15);
    let pick = scored[0];
    for (const c of scored) if (value(c) > value(pick)) pick = c;
    // Open book partly in view → keep the fully visible page.
    // Then trim any dark background strip left along the sides.
    let quad = pick.quad;
    if (!pick.dark) {
      const split = splitAtGutter(cv, blur, pick.quad, pick.book);
      quad = tightenToPaper(cv, blur, split.quad, split.gutterSide);
    }

    // Edges were dilated, so contours sit just outside the border:
    // pull corners ~0.8% towards the centre to avoid a strip of background.
    const cx = quad.reduce((s, p) => s + p.x, 0) / 4;
    const cy = quad.reduce((s, p) => s + p.y, 0) / 4;
    const k = 0.016;
    const inset = quad.map((p) => ({
      x: Math.min(W, Math.max(0, p.x + (cx - p.x) * k)),
      y: Math.min(H, Math.max(0, p.y + (cy - p.y) * k)),
    })) as Quad;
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

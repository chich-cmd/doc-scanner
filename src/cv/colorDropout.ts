import { MatGuard, type CV } from '../lib/opencv';
import { estimateBackground } from './filters';

/**
 * Removes colored ink (red/blue pens, highlighters) from an RGB Mat in place,
 * keeping black/gray print (low saturation).
 *
 *  - Pen strokes (saturated, darker): replaced by the local paper color.
 *  - Highlighter areas (saturated, bright): luminance-preserving fill — the
 *    pixel becomes paper color scaled by its relative brightness, so the
 *    yellow/pink tint disappears while black text underneath stays intact
 *    (including its anti-aliased edges).
 */
export function colorDropout(cv: CV, rgb: CV, satThreshold = 60) {
  const g = new MatGuard();
  try {
    const hsv = g.track(new cv.Mat());
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const ch = g.track(new cv.MatVector());
    cv.split(hsv, ch);
    const s = g.track(ch.get(1));
    const v = g.track(ch.get(2));
    const luma = g.track(new cv.Mat());
    cv.cvtColor(rgb, luma, cv.COLOR_RGB2GRAY);

    const sat = g.track(new cv.Mat());
    cv.threshold(s, sat, satThreshold, 255, cv.THRESH_BINARY);
    const k3 = g.track(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3)));
    cv.morphologyEx(sat, sat, cv.MORPH_OPEN, k3); // drop single-pixel chroma noise

    // Highlighter: saturated AND light (luma > 150). Pens are dark (luma ~60-100).
    const light = g.track(new cv.Mat());
    cv.threshold(luma, light, 150, 255, cv.THRESH_BINARY);
    const hl = g.track(new cv.Mat());
    cv.bitwise_and(sat, light, hl);
    // Close over the text inside the highlight, then grow a bit for the rim.
    const k9 = g.track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));
    cv.morphologyEx(hl, hl, cv.MORPH_CLOSE, k9);
    cv.dilate(hl, hl, k3, new cv.Point(-1, -1), 2);

    // Pen: saturated, not too dark (keeps black print), grown over AA fringes.
    const pen = g.track(new cv.Mat());
    const notBlack = g.track(new cv.Mat());
    cv.threshold(v, notBlack, 60, 255, cv.THRESH_BINARY);
    cv.bitwise_and(sat, notBlack, pen);
    cv.dilate(pen, pen, k3, new cv.Point(-1, -1), 2);
    const notDark = g.track(new cv.Mat());
    cv.threshold(v, notDark, 105, 255, cv.THRESH_BINARY);
    cv.bitwise_and(pen, notDark, pen);

    const bg = g.track(estimateBackground(cv, rgb));

    // Per-pixel compositing (views are taken right before the loop; no wasm
    // allocation happens inside it, so the heap views stay valid).
    const px = rgb.data as Uint8Array;
    const bp = bg.data as Uint8Array;
    const hp = hl.data as Uint8Array;
    const pp = pen.data as Uint8Array;
    const vp = v.data as Uint8Array;
    const n = rgb.rows * rgb.cols;
    for (let i = 0; i < n; i++) {
      const j = i * 3;
      if (hp[i]) {
        const vb = Math.max(bp[j], bp[j + 1], bp[j + 2], 1);
        const r = Math.min(1, vp[i] / vb);
        // smoothstep(0.55, 0.9, r): bright → pure paper, dark → keep darkness
        let t = (r - 0.55) / 0.35;
        t = t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);
        const f = t + (1 - t) * r;
        px[j] = bp[j] * f;
        px[j + 1] = bp[j + 1] * f;
        px[j + 2] = bp[j + 2] * f;
      } else if (pp[i]) {
        px[j] = bp[j];
        px[j + 1] = bp[j + 1];
        px[j + 2] = bp[j + 2];
      }
    }
  } finally {
    g.release();
  }
}

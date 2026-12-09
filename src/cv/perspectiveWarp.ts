import { MatGuard, type CV } from '../lib/opencv';
import type { Quad } from '../types';

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** Output size of the flattened document, preserving the quad's aspect. */
export function warpedSize(q: Quad, maxSide = Infinity) {
  const [tl, tr, br, bl] = q;
  let w = Math.max(dist(tl, tr), dist(bl, br));
  let h = Math.max(dist(tl, bl), dist(tr, br));
  const s = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(8, Math.round(w * s));
  h = Math.max(8, Math.round(h * s));
  return { w, h };
}

/**
 * Perspective-corrects `src` so that `quad` becomes an upright rectangle.
 * Returns a NEW Mat (caller owns and must delete it).
 */
export function warpPerspective(cv: CV, src: CV, quad: Quad, maxSide = 3000): CV {
  const g = new MatGuard();
  try {
    const { w, h } = warpedSize(quad, maxSide);
    const srcPts = g.track(
      cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap((p) => [p.x, p.y])),
    );
    const dstPts = g.track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]));
    const M = g.track(cv.getPerspectiveTransform(srcPts, dstPts));
    const dst = new cv.Mat();
    try {
      cv.warpPerspective(src, dst, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
    } catch (e) {
      dst.delete();
      throw e;
    }
    return dst;
  } finally {
    g.release();
  }
}

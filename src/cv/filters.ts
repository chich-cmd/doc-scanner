import { MatGuard, type CV } from '../lib/opencv';
import type { FilterType, Rotation } from '../types';

const odd = (n: number) => (Math.round(n) % 2 === 0 ? Math.round(n) + 1 : Math.round(n));

/**
 * Estimates the paper/illumination map of an 8-bit image (1 or 3 ch):
 * downscale → dilate (erases dark text) → median blur → upscale.
 * Returns a NEW Mat with the same size/type as src.
 */
export function estimateBackground(cv: CV, src: CV): CV {
  const g = new MatGuard();
  try {
    const work = 720;
    const s = Math.min(1, work / Math.max(src.cols, src.rows));
    const small = g.track(new cv.Mat());
    cv.resize(src, small, new cv.Size(Math.max(1, Math.round(src.cols * s)), Math.max(1, Math.round(src.rows * s))), 0, 0, cv.INTER_AREA);
    const k = g.track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7)));
    cv.dilate(small, small, k, new cv.Point(-1, -1), 2);
    const ks = odd(Math.max(small.cols, small.rows) / 30); // ~21-25px at 720
    cv.medianBlur(small, small, Math.max(5, ks));
    const bg = new cv.Mat();
    cv.resize(small, bg, new cv.Size(src.cols, src.rows), 0, 0, cv.INTER_LINEAR);
    return bg;
  } finally {
    g.release();
  }
}

/** Divides src by its background map → uniform white paper, no shadows. In place. */
function normalizeIllumination(cv: CV, rgb: CV) {
  const g = new MatGuard();
  try {
    const bg = g.track(estimateBackground(cv, rgb));
    cv.divide(rgb, bg, rgb, 255);
  } finally {
    g.release();
  }
}

/** Shadow removal: dilate+blur illumination map, then src / bg. */
export function shadowRemoval(cv: CV, rgb: CV) {
  normalizeIllumination(cv, rgb);
  // Mild stretch so near-white paper becomes pure white and ink stays crisp.
  rgb.convertTo(rgb, -1, 1.08, -255 * 0.08);
}

/** CamScanner-style "magic color": flat white paper, deep text, vivid color. */
export function magicColor(cv: CV, rgb: CV) {
  const g = new MatGuard();
  try {
    normalizeIllumination(cv, rgb);
    // Contrast curve anchored at white: whites stay white, ink gets darker.
    rgb.convertTo(rgb, -1, 1.35, -255 * 0.35);

    // Saturation boost in HSV.
    const hsv = g.track(new cv.Mat());
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const ch = g.track(new cv.MatVector());
    cv.split(hsv, ch);
    const s = ch.get(1);
    try {
      s.convertTo(s, -1, 1.4, 0);
      ch.set(1, s);
    } finally {
      s.delete();
    }
    cv.merge(ch, hsv);
    cv.cvtColor(hsv, rgb, cv.COLOR_HSV2RGB);

    // Unsharp mask for crisper glyph edges.
    const blur = g.track(new cv.Mat());
    cv.GaussianBlur(rgb, blur, new cv.Size(0, 0), 1.6);
    cv.addWeighted(rgb, 1.5, blur, -0.5, 0, rgb);
  } finally {
    g.release();
  }
}

/** Black & white document: illumination-normalized adaptive threshold. Returns RGB in place. */
export function blackWhite(cv: CV, rgb: CV) {
  const g = new MatGuard();
  try {
    const gray = g.track(new cv.Mat());
    cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
    const bg = g.track(estimateBackground(cv, gray));
    cv.divide(gray, bg, gray, 255);

    const block = Math.max(15, odd(Math.max(gray.cols, gray.rows) / 45));
    const adapt = g.track(new cv.Mat());
    cv.adaptiveThreshold(gray, adapt, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, block, 12);
    // Only accept "ink" pixels that are also genuinely darker than paper —
    // kills speckle noise that adaptive thresholding creates in flat areas.
    const dark = g.track(new cv.Mat());
    cv.threshold(gray, dark, 215, 255, cv.THRESH_BINARY_INV);
    cv.bitwise_and(adapt, dark, adapt);
    // Fill holes in bold glyphs: strongly dark pixels are always ink.
    const veryDark = g.track(new cv.Mat());
    cv.threshold(gray, veryDark, 110, 255, cv.THRESH_BINARY_INV);
    cv.bitwise_or(adapt, veryDark, adapt);
    cv.bitwise_not(adapt, gray);
    cv.cvtColor(gray, rgb, cv.COLOR_GRAY2RGB);
  } finally {
    g.release();
  }
}

export function applyFilter(cv: CV, rgb: CV, filter: FilterType) {
  switch (filter) {
    case 'magic':
      return magicColor(cv, rgb);
    case 'shadow':
      return shadowRemoval(cv, rgb);
    case 'bw':
      return blackWhite(cv, rgb);
    default:
      return;
  }
}

/** brightness/contrast in -100..100. Contrast pivots around mid-gray. In place. */
export function brightnessContrast(rgb: CV, brightness: number, contrast: number) {
  if (!brightness && !contrast) return;
  const alpha = contrast >= 0 ? 1 + contrast / 100 : 1 + contrast / 150; // 0.33..2
  const beta = 128 * (1 - alpha) + brightness * 1.28;
  rgb.convertTo(rgb, -1, alpha, beta);
}

/** Returns a NEW rotated Mat, or null when rotation is 0. */
export function rotate(cv: CV, src: CV, rotation: Rotation): CV | null {
  if (!rotation) return null;
  const code =
    rotation === 90 ? cv.ROTATE_90_CLOCKWISE : rotation === 180 ? cv.ROTATE_180 : cv.ROTATE_90_COUNTERCLOCKWISE;
  const dst = new cv.Mat();
  try {
    cv.rotate(src, dst, code);
  } catch (e) {
    dst.delete();
    throw e;
  }
  return dst;
}

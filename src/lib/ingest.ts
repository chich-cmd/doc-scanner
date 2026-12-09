import { getCvSync, loadOpenCV } from './opencv';
import { canvasToBlob, ctx2d, drawScaled, releaseCanvas, sourceSize, blobToBitmap, closeSource } from './image';
import { defaultQuad, detectFromImageData, scaleQuad } from '../cv/edgeDetection';
import type { Quad } from '../types';
import type { NewPageInput } from '../store/PagesContext';

/** Max long side of stored originals — keeps iOS memory in check while
 *  still giving ~300dpi for an A4 page. */
export const ORIGINAL_MAX = 3200;

/** Detects the document on a downscaled copy. Never throws. */
export function detectCorners(canvas: HTMLCanvasElement): Quad | null {
  const cv = getCvSync();
  if (!cv) return null;
  const small = drawScaled(canvas, 640);
  try {
    const img = ctx2d(small).getImageData(0, 0, small.width, small.height);
    const q = detectFromImageData(cv, img, 640, 0.1);
    return q ? scaleQuad(q, canvas.width / small.width) : null;
  } catch (e) {
    console.warn('detect failed', e);
    return null;
  } finally {
    releaseCanvas(small);
  }
}

/** Turns any drawable source (video frame / decoded file) into a page input. */
export async function ingestSource(src: CanvasImageSource, knownQuad?: Quad | null): Promise<NewPageInput> {
  const { w, h } = sourceSize(src);
  const canvas = drawScaled(src, ORIGINAL_MAX);
  try {
    const s = canvas.width / w;
    let corners: Quad | null = knownQuad ? scaleQuad(knownQuad, s) : null;
    if (!corners) {
      // Wait briefly for OpenCV if it is still compiling.
      if (!getCvSync()) await Promise.race([loadOpenCV().catch(() => null), new Promise((r) => setTimeout(r, 4000))]);
      corners = detectCorners(canvas);
    }
    const original = await canvasToBlob(canvas, 'image/jpeg', 0.95);
    return {
      original,
      width: canvas.width,
      height: canvas.height,
      corners: corners ?? defaultQuad(canvas.width, canvas.height),
    };
  } finally {
    releaseCanvas(canvas);
    void h;
  }
}

export async function ingestFile(file: Blob): Promise<NewPageInput> {
  const bmp = await blobToBitmap(file);
  try {
    return await ingestSource(bmp);
  } finally {
    closeSource(bmp);
  }
}

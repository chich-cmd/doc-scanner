/* Browser-side wrappers around the pipeline (canvas <-> OpenCV). */
import type { CV } from '../lib/opencv';
import type { PageEdit } from '../types';
import { renderCore, applyStrokes } from './pipeline';
import {
  blobToBitmap,
  canvasToBlob,
  closeSource,
  createCanvas,
  ctx2d,
  drawScaled,
  makeThumb,
  releaseCanvas,
  sourceSize,
} from '../lib/image';

export const FULL_OUTPUT_MAX = 3000;
export const PREVIEW_OUTPUT_MAX = 1400;

/** Renders the base image (everything except whiteout strokes) to a new canvas.
 *  `source` is the original image or a downscaled copy of it; `origWidth` is
 *  the original image width used to map corner coordinates. */
export function renderBase(
  cv: CV,
  source: CanvasImageSource,
  origWidth: number,
  edit: PageEdit,
  outMax: number,
): HTMLCanvasElement {
  const { w, h } = sourceSize(source);
  const tmp = source instanceof HTMLCanvasElement ? source : drawScaled(source, Math.max(w, h));
  try {
    const img = ctx2d(tmp).getImageData(0, 0, w, h);
    const out = renderCore(cv, img, edit, w / origWidth, outMax);
    const c = createCanvas(out.width, out.height);
    ctx2d(c).putImageData(new ImageData(out.data as Uint8ClampedArray<ArrayBuffer>, out.width, out.height), 0, 0);
    return c;
  } finally {
    if (tmp !== source) releaseCanvas(tmp);
  }
}

export function copyCanvas(src: HTMLCanvasElement) {
  const c = createCanvas(src.width, src.height);
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c;
}

/** Full-resolution processing of one page: returns processed JPEG + thumbnail. */
export async function processFull(cv: CV, original: Blob, origWidth: number, edit: PageEdit) {
  const bmp = await blobToBitmap(original);
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = renderBase(cv, bmp, origWidth, edit, FULL_OUTPUT_MAX);
    applyStrokes(canvas, edit.strokes);
    const processed = await canvasToBlob(canvas, 'image/jpeg', 0.92);
    const thumb = await makeThumb(canvas);
    return { processed, thumb, width: canvas.width, height: canvas.height };
  } finally {
    closeSource(bmp);
    releaseCanvas(canvas);
  }
}

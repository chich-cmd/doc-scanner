/* Canvas / Blob helpers. Canvases are explicitly shrunk to 0x0 when done
 * (releaseCanvas) because iOS Safari caps total canvas memory. */

export function createCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function releaseCanvas(c: HTMLCanvasElement | null | undefined) {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

export function ctx2d(c: HTMLCanvasElement) {
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  return ctx;
}

export function fitSize(w: number, h: number, maxSide: number) {
  const s = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.round(w * s), h: Math.round(h * s), scale: s };
}

export function canvasToBlob(c: HTMLCanvasElement, type = 'image/jpeg', quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('이미지 인코딩 실패'))), type, quality),
  );
}

export async function blobToBitmap(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    } catch {
      /* fall through to <img> decoding (older Safari) */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function sourceSize(src: CanvasImageSource): { w: number; h: number } {
  if (src instanceof HTMLVideoElement) return { w: src.videoWidth, h: src.videoHeight };
  if (src instanceof HTMLImageElement) return { w: src.naturalWidth, h: src.naturalHeight };
  const s = src as { width: number; height: number };
  return { w: s.width, h: s.height };
}

export function closeSource(src: unknown) {
  if (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap) src.close();
  else if (src instanceof HTMLCanvasElement) releaseCanvas(src);
}

/** Draws a source into a new canvas, downscaling so the longer side <= maxSide. */
export function drawScaled(src: CanvasImageSource, maxSide: number): HTMLCanvasElement {
  const { w, h } = sourceSize(src);
  const f = fitSize(w, h, maxSide);
  const c = createCanvas(f.w, f.h);
  const ctx = ctx2d(c);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, f.w, f.h);
  return c;
}

/** Decodes any image Blob/File, caps its resolution and re-encodes as JPEG. */
export async function normalizeImageFile(file: Blob, maxSide: number) {
  const bmp = await blobToBitmap(file);
  try {
    const c = drawScaled(bmp, maxSide);
    try {
      const blob = await canvasToBlob(c, 'image/jpeg', 0.95);
      return { blob, width: c.width, height: c.height };
    } finally {
      releaseCanvas(c);
    }
  } finally {
    closeSource(bmp);
  }
}

export async function makeThumb(src: CanvasImageSource, maxSide = 360) {
  const c = drawScaled(src, maxSide);
  try {
    return await canvasToBlob(c, 'image/jpeg', 0.75);
  } finally {
    releaseCanvas(c);
  }
}

export const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

export function uid() {
  return (crypto as Crypto & { randomUUID?: () => string }).randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

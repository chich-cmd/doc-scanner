import { PDFDocument } from 'pdf-lib';
import { getBlob } from './db';
import { blobToBitmap, canvasToBlob, closeSource, drawScaled, releaseCanvas, sourceSize, nextFrame } from './image';
import { whenProcessed, enqueue } from './processor';
import type { PageMeta } from '../types';

export type Quality = 'high' | 'normal' | 'low';

export const QUALITY: Record<Quality, { label: string; desc: string; q: number; max: number }> = {
  high: { label: '고화질', desc: 'JPEG 92% · 원본 해상도', q: 0.92, max: Infinity },
  normal: { label: '일반', desc: 'JPEG 72% · 최대 2000px', q: 0.72, max: 2000 },
  low: { label: '저용량', desc: 'JPEG 50% · 최대 1400px', q: 0.5, max: 1400 },
};

// A4 in PDF points (1pt = 1/72 inch)
const A4_W = 595.28;
const A4_H = 841.89;

async function ensureProcessed(page: PageMeta) {
  if (page.status !== 'ready') {
    enqueue(page.id);
    await whenProcessed(page.id);
  }
  let blob = await getBlob(page.id, 'processed');
  if (!blob) {
    enqueue(page.id);
    await whenProcessed(page.id);
    blob = await getBlob(page.id, 'processed');
  }
  if (!blob) throw new Error('페이지 이미지를 준비하지 못했습니다.');
  return blob;
}

/** Encodes one page as JPEG bytes for the given quality preset. */
export async function encodePage(page: PageMeta, quality: Quality) {
  const blob = await ensureProcessed(page);
  const preset = QUALITY[quality];
  const bmp = await blobToBitmap(blob);
  try {
    const { w, h } = sourceSize(bmp);
    // High quality + already a 92% JPEG at full res → embed as-is (no double compression).
    if (quality === 'high' && blob.type === 'image/jpeg') {
      return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
    }
    const c = drawScaled(bmp, preset.max);
    try {
      const out = await canvasToBlob(c, 'image/jpeg', preset.q);
      return { bytes: new Uint8Array(await out.arrayBuffer()), w: c.width, h: c.height };
    } finally {
      releaseCanvas(c);
    }
  } finally {
    closeSource(bmp);
  }
}

export async function buildPdf(
  pages: PageMeta[],
  quality: Quality,
  title: string,
  onProgress?: (done: number, total: number) => void,
): Promise<Blob> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator('Pocket Scanner (PWA)');
  pdf.setProducer('pdf-lib');
  pdf.setCreationDate(new Date());
  onProgress?.(0, pages.length);
  for (let i = 0; i < pages.length; i++) {
    const { bytes, w, h } = await encodePage(pages[i], quality);
    const img = await pdf.embedJpg(bytes);
    const landscape = w > h;
    const pw = landscape ? A4_H : A4_W;
    const ph = landscape ? A4_W : A4_H;
    const s = Math.min(pw / w, ph / h);
    const dw = w * s;
    const dh = h * s;
    const page = pdf.addPage([pw, ph]);
    page.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
    onProgress?.(i + 1, pages.length);
    await nextFrame();
  }
  const bytes = await pdf.save({ useObjectStreams: true });
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
}

/** Estimates the final PDF size by encoding up to 3 evenly spread sample pages. */
export async function estimatePdfSize(pages: PageMeta[], quality: Quality): Promise<number> {
  if (!pages.length) return 0;
  const n = Math.min(3, pages.length);
  const idx = Array.from({ length: n }, (_, i) => Math.round((i * (pages.length - 1)) / Math.max(1, n - 1)));
  let sum = 0;
  for (const i of [...new Set(idx)]) {
    const { bytes } = await encodePage(pages[i], quality);
    sum += bytes.byteLength;
  }
  const avg = sum / new Set(idx).size;
  return avg * pages.length + 1200 + pages.length * 600; // + PDF structure overhead
}

export function formatMB(bytes: number) {
  const mb = bytes / (1024 * 1024);
  return mb < 0.1 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

export function defaultFileName(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `Scan_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.pdf`;
}

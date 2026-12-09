export interface Point {
  x: number;
  y: number;
}
/** Corners ordered TL, TR, BR, BL in ORIGINAL image pixel coordinates. */
export type Quad = [Point, Point, Point, Point];

export type FilterType = 'original' | 'magic' | 'shadow' | 'bw';
export type Rotation = 0 | 90 | 180 | 270;

/** One whiteout brush stroke. Coordinates are normalized (0..1) in the final
 *  (rotated) output image; `size` is the brush diameter relative to the
 *  output's longer side, so it is rotation invariant. */
export interface Stroke {
  points: Point[];
  size: number;
}

export interface PageEdit {
  corners: Quad;
  rotation: Rotation;
  brightness: number; // -100..100
  contrast: number; // -100..100
  filter: FilterType;
  colorDropout: boolean;
  strokes: Stroke[];
}

export type PageStatus = 'pending' | 'ready' | 'error';

/** Lightweight metadata kept in React state. Image data lives only in IndexedDB. */
export interface PageMeta {
  id: string;
  order: number;
  createdAt: number;
  width: number; // original width
  height: number; // original height
  edit: PageEdit;
  status: PageStatus;
  /** Bumped every time the processed blob changes (cache-busting for <BlobImage>). */
  rev: number;
  outWidth?: number;
  outHeight?: number;
}

export const FILTER_LABELS: Record<FilterType, string> = {
  original: '원본',
  magic: '매직 컬러',
  shadow: '그림자 제거',
  bw: '흑백 문서',
};

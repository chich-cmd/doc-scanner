import type { Quad } from '../types';

/**
 * Temporal stabilizer for live document detection.
 *  - small movements (hand shake) are followed with smoothing;
 *  - a different outline only replaces the shown one after it has been seen
 *    in `confirmFrames` consecutive frames (single-frame misdetections never
 *    make the outline jump);
 *  - the outline is hidden only after `dropFrames` consecutive misses.
 */
export class QuadStabilizer {
  shown: Quad | null = null;
  updatedAt = 0;
  private pending: Quad | null = null;
  private pendingCount = 0;
  private misses = 0;

  constructor(
    private confirmFrames = 3,
    private dropFrames = 4,
    private closeRatio = 0.05,
  ) {}

  private close(a: Quad, b: Quad, diag: number) {
    let m = 0;
    for (let i = 0; i < 4; i++) m = Math.max(m, Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y));
    return m < diag * this.closeRatio;
  }

  /** Feeds one detection (or null). `diag` = frame diagonal in the same units. */
  push(q: Quad | null, diag: number, now = performance.now()): Quad | null {
    if (!q) {
      this.pending = null;
      this.pendingCount = 0;
      if (++this.misses >= this.dropFrames) this.shown = null;
      return this.shown;
    }
    this.misses = 0;
    if (!this.shown) {
      // First appearance also needs confirmation, but only 2 frames.
      if (this.pending && this.close(this.pending, q, diag)) this.pendingCount++;
      else {
        this.pending = q;
        this.pendingCount = 1;
      }
      if (this.pendingCount >= Math.min(2, this.confirmFrames)) this.accept(q, now);
      return this.shown;
    }
    if (this.close(this.shown, q, diag)) {
      const s = this.shown;
      this.shown = q.map((p, i) => ({ x: s[i].x * 0.5 + p.x * 0.5, y: s[i].y * 0.5 + p.y * 0.5 })) as Quad;
      this.updatedAt = now;
      this.pending = null;
      this.pendingCount = 0;
      return this.shown;
    }
    if (this.pending && this.close(this.pending, q, diag)) this.pendingCount++;
    else {
      this.pending = q;
      this.pendingCount = 1;
    }
    if (this.pendingCount >= this.confirmFrames) this.accept(q, now);
    return this.shown;
  }

  private accept(q: Quad, now: number) {
    this.shown = q;
    this.updatedAt = now;
    this.pending = null;
    this.pendingCount = 0;
  }

  reset() {
    this.shown = null;
    this.pending = null;
    this.pendingCount = 0;
    this.misses = 0;
  }
}

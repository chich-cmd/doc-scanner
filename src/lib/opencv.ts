/* OpenCV.js async loader. The ~13MB build (wasm inlined) is self-hosted in
 * /public/opencv and loaded lazily via a <script> tag exactly once. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CV = any;

declare global {
  interface Window {
    cv?: CV;
  }
}

let cvInstance: CV | null = null;
let loadPromise: Promise<CV> | null = null;
type Listener = (s: CvLoadState) => void;
export type CvLoadState = 'idle' | 'loading' | 'ready' | 'error';
let state: CvLoadState = 'idle';
const listeners = new Set<Listener>();

function setState(s: CvLoadState) {
  state = s;
  listeners.forEach((l) => l(s));
}

export function getCvState() {
  return state;
}
export function onCvState(l: Listener) {
  listeners.add(l);
  return () => listeners.delete(l);
}
/** Returns cv synchronously if already initialized, else null. */
export function getCvSync(): CV | null {
  return cvInstance;
}

async function resolveModule(raw: CV): Promise<CV> {
  // The emscripten MODULARIZE build exposes either a ready module, a Promise,
  // or (older builds) a module that fires onRuntimeInitialized.
  if (raw && raw.Mat) return raw;
  if (raw && typeof raw.then === 'function') {
    const mod = await raw;
    if (mod && mod.Mat) return mod;
  }
  return new Promise((resolve) => {
    raw.onRuntimeInitialized = () => resolve(raw);
  });
}

export function loadOpenCV(): Promise<CV> {
  if (cvInstance) return Promise.resolve(cvInstance);
  if (loadPromise) return loadPromise;
  setState('loading');
  loadPromise = new Promise<CV>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${import.meta.env.BASE_URL}opencv/opencv.js`;
    script.async = true;
    script.onload = async () => {
      try {
        const mod = await resolveModule(window.cv);
        cvInstance = mod;
        window.cv = mod;
        setState('ready');
        resolve(mod);
      } catch (e) {
        setState('error');
        reject(e);
      }
    };
    script.onerror = () => {
      setState('error');
      loadPromise = null;
      reject(new Error('OpenCV.js를 불러오지 못했습니다.'));
    };
    document.head.appendChild(script);
  });
  return loadPromise;
}

/** Tracks Mats/MatVectors created during an operation so they can all be
 *  released in a `finally` block — no wasm heap leaks even on exceptions. */
export class MatGuard {
  private items: { delete(): void; isDeleted?: () => boolean }[] = [];
  track<T extends { delete(): void }>(m: T): T {
    this.items.push(m);
    return m;
  }
  release() {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const m = this.items[i];
      try {
        if (!m.isDeleted || !m.isDeleted()) m.delete();
      } catch {
        /* already freed */
      }
    }
    this.items = [];
  }
}

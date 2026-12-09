// Copies the OpenCV.js WebAssembly build into public/ so it is self-hosted
// (works offline once the PWA has cached it, no third-party CDN).
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
let src;
try {
  src = join(dirname(require.resolve('@techstark/opencv-js/package.json')), 'dist', 'opencv.js');
} catch {
  console.warn('[copy-opencv] @techstark/opencv-js not installed yet, skipping');
  process.exit(0);
}
if (!existsSync(src)) {
  console.error('[copy-opencv] opencv.js not found at', src);
  process.exit(1);
}
mkdirSync('public/opencv', { recursive: true });
copyFileSync(src, 'public/opencv/opencv.js');
console.log('[copy-opencv] public/opencv/opencv.js ready');

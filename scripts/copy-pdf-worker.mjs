// Puts the PDF reader's worker where the browser can load it. The legacy
// build: it carries polyfills, so PDFs also open in browsers that are not the
// very newest (Safari 18 and older Chrome lack APIs the modern build needs).
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('public', { recursive: true });
copyFileSync('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'public/pdf.worker.legacy.min.mjs');

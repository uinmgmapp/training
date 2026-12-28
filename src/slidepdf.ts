// Turns the Training Team's own slides (a PDF saved from PowerPoint, Keynote, Google Slides or Canva) into slide pictures, one per page, in the browser.
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

export type Page = { blob: Blob; text: string };
export const MAX_PAGES = 100;

export async function pdfPages(f: File, onPage: (n: number, total: number) => void): Promise<Page[]> {
  const pdf = await getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false }).promise;
  if (pdf.numPages > MAX_PAGES) { await pdf.destroy(); throw new Error(`too-many:${pdf.numPages}`); }
  const out: Page[] = [];
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      onPage(n, pdf.numPages);
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(4, 1600 / base.width) });
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const g = cv.getContext('2d')!;
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      const blob = await new Promise<Blob>((ok, bad) => cv.toBlob((b) => (b ? ok(b) : bad(new Error('render'))), 'image/jpeg', 0.86));
      const tc = await page.getTextContent();
      const text = tc.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('').replace(/[ \t]+/g, ' ').trim();
      out.push({ blob, text });
      page.cleanup();
    }
  } finally { await pdf.destroy(); }
  return out;
}

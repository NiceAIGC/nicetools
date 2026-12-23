import { useEffect, useState } from "react";
import PreviewWorker from "./preview.worker.ts?worker&inline";
import type { PreviewJob } from "./preview.worker";
import type { Mark, Sheet } from "./layers";
import type { RawPage } from "./readers";
import { paintScanPage } from "./paint";
import { computePageGeometry } from "./scan";
import type { PageGeometry, ScanSettings } from "./scan";

type Live = () => boolean;
type Input = {
  source: HTMLCanvasElement;
  geo: PageGeometry;
  settings: ScanSettings;
};
export type PreviewFrame = Input & {
  page: RawPage;
  index: number;
  base: HTMLCanvasElement;
};

// Source, clean scan and thumbnail canvases share one LRU. Never retain the document via a cache key.
const pageIds = new WeakMap<RawPage, number>();
let serial = 0;
function sourceKey(page: RawPage, width: number) {
  if (!pageIds.has(page)) pageIds.set(page, ++serial);
  return `${pageIds.get(page)}:${width}`;
}

function previewSize(page: RawPage, settings: ScanSettings, index: number, pixels: number) {
  const geo = computePageGeometry(page, settings, index);
  const limit = Math.min(
    1,
    4096 / Math.max(geo.contentW, geo.contentH, geo.outW, geo.outH),
    Math.sqrt(pixels / Math.max(geo.contentW * geo.contentH, geo.outW * geo.outH)),
  );
  if (limit === 1) return { settings, geo };
  const scaled = { ...settings, dpi: settings.dpi * limit };
  return { settings: scaled, geo: computePageGeometry(page, scaled, index) };
}

export class PreviewCache {
  private readonly limit = (window.matchMedia("(pointer: coarse)").matches ? 48 : 80) * 1024 ** 2;
  private bytes = 0;
  private images = new Map<string, HTMLCanvasElement>();
  private sources = new Map<string, Promise<HTMLCanvasElement>>();
  private worker?: Worker | null;
  private cancel?: () => void;
  private painting = Promise.resolve();
  private reading = Promise.resolve();
  private thumbnails = [Promise.resolve(), Promise.resolve()];
  private lane = 0;

  private get(key: string) {
    const canvas = this.images.get(key);
    if (canvas) {
      this.images.delete(key);
      this.images.set(key, canvas);
    }
    return canvas;
  }

  private put(key: string, canvas: HTMLCanvasElement) {
    this.images.set(key, canvas);
    this.bytes += 4 * canvas.width * canvas.height;
    for (const [oldKey, old] of this.images) {
      if (this.bytes <= this.limit) break;
      this.images.delete(oldKey);
      this.bytes -= 4 * old.width * old.height;
    }
  }

  // A fast scrub can unmount several windows of thumbnails before pdf.js resolves.
  // Keep their work off the foreground lane and skip obsolete requests before prepare.
  thumbnail(page: RawPage, live: Live) {
    const lane = this.lane++ % this.thumbnails.length;
    const task = this.thumbnails[lane].then(async () => {
      if (!live()) return;
      await page.prepare?.();
      if (!live()) return;
      const width = Math.max(1, Math.round(88 * Math.min(1, page.widthPt / page.heightPt)));
      return this.source(page, width);
    });
    this.thumbnails[lane] = task.then(() => undefined, () => undefined);
    return task;
  }

  private source(page: RawPage, width: number) {
    const key = sourceKey(page, width);
    const cached = this.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = this.sources.get(key);
    if (pending) return pending;
    const request = page.render(width).then((canvas) => {
      this.put(key, canvas);
      return canvas;
    }).finally(() => this.sources.delete(key));
    this.sources.set(key, request);
    return request;
  }

  async load(sheet: Sheet, options: ScanSettings, live: Live): Promise<PreviewFrame | undefined> {
    const { page, index } = sheet;
    await page.prepare?.();
    if (!live()) return;
    // Allow three pairs of source and output canvases, leaving room for thumbnails.
    const { geo, settings } = previewSize(page, options, index, this.limit / 28);
    const request = this.get(sourceKey(page, geo.contentW)) ?? this.reading.then(() => {
      if (live()) return this.source(page, geo.contentW);
    });
    if (request instanceof Promise) this.reading = request.then(() => undefined, () => undefined);
    const source = await request;
    if (!source || !live()) return;
    const key = `${sourceKey(page, geo.contentW)}:${index}:${JSON.stringify(settings)}`;
    const input = { source, geo, settings };
    const base = this.get(key) ?? await this.paint(input, [], live, key);
    if (base && live()) return { ...input, page, index, base };
  }

  // Serialize transfers as well as pixel passes. Superseded requests never enter the worker queue.
  paint(input: Input, marks: Mark<HTMLCanvasElement>[], live: Live, key?: string) {
    const next = this.painting.then(async () => {
      if (!live()) return;
      const hit = key && this.get(key);
      if (hit) return hit;
      const { source, settings, geo } = input;
      let canvas = document.createElement("canvas");
      canvas.width = geo.outW;
      canvas.height = geo.outH;
      if (this.worker !== null && typeof OffscreenCanvas !== "undefined" &&
          typeof createImageBitmap === "function" && typeof Worker !== "undefined") {
        try {
          const bitmap = await this.process(input, marks, live);
          if (!bitmap) return;
          try {
            if (!live()) return;
            const renderer = canvas.getContext("bitmaprenderer");
            if (renderer) renderer.transferFromImageBitmap(bitmap);
            else canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
          } finally {
            bitmap.close();
          }
          if (key) this.put(key, canvas);
          return canvas;
        } catch {
          // Worker startup, transfer or offscreen 2D can be blocked independently by the browser.
          this.worker?.terminate();
          this.worker = null;
          if (!live()) return;
          canvas = document.createElement("canvas");
          canvas.width = geo.outW;
          canvas.height = geo.outH;
        }
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("无法创建扫描预览画布");
      paintScanPage(ctx, source, geo, settings, marks);
      if (key) this.put(key, canvas);
      return canvas;
    });
    this.painting = next.then(() => undefined, () => undefined);
    return next;
  }

  private async process(input: Input, marks: Mark<HTMLCanvasElement>[], live: Live) {
    const source = await createImageBitmap(input.source);
    const transfers = [source];
    try {
      const job: PreviewJob = {
        source,
        geo: { ...input.geo, textMatrix: null },
        settings: input.settings,
        marks: [],
      };
      for (const mark of marks) {
        if (!live()) return;
        const image = await createImageBitmap(mark.image);
        transfers.push(image);
        job.marks.push({ ...mark, image });
      }
      if (!live()) return;
      const worker = this.worker ??= new PreviewWorker();
      const { promise, resolve, reject } = Promise.withResolvers<ImageBitmap>();
      this.cancel = () => reject(new Error("预览已关闭"));
      worker.onmessage = (event: MessageEvent<ImageBitmap>) => resolve(event.data);
      worker.onmessageerror = reject;
      worker.onerror = (event) => {
        event.preventDefault();
        reject(event.error);
      };
      worker.postMessage(job, transfers);
      transfers.length = 0;
      return await promise;
    } finally {
      for (const bitmap of transfers) bitmap.close();
      this.cancel = undefined;
      if (this.worker) this.worker.onmessage = this.worker.onmessageerror = this.worker.onerror = null;
    }
  }

  dispose() {
    this.cancel?.();
    this.worker?.terminate();
    this.worker = undefined;
    this.images.clear();
    this.bytes = 0;
  }
}

export function usePreviewFrame(sheets: Sheet[], current: number, settings: ScanSettings, detail: boolean) {
  const [cache] = useState(() => new PreviewCache());
  const [frame, setFrame] = useState<PreviewFrame>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => () => cache.dispose(), [cache]);
  useEffect(() => {
    let active = true;
    let prefetch: number | undefined;
    const live = () => active;
    const options = { ...settings, dpi: detail ? Math.max(150, settings.dpi) : 96 };
    setError("");
    setBusy(true);
    async function neighbors() {
      for (const sheet of [sheets[current + 1], sheets[current - 1]]) {
        if (!active) return;
        if (sheet) {
          // Speculative errors belong to the requested page only, never to the visible one.
          await cache.load(sheet, options, live).catch(() => undefined);
        }
      }
    }
    const timer = window.setTimeout(() => {
      void cache.load(sheets[current], options, live).then((next) => {
        if (!next || !active) return;
        setFrame(next);
        setBusy(false);
        prefetch = window.setTimeout(neighbors, 220);
      }, () => {
        if (active) {
          setBusy(false);
          setError("此页预览失败，请检查文档或切换页面");
        }
      });
    }, frame?.page === sheets[current].page ? 65 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(prefetch);
    };
  }, [cache, current, sheets, settings, detail]);
  const currentFrame = frame?.page === sheets[current].page && frame.index === current ? frame : undefined;
  return { cache, frame: currentFrame, error, busy };
}

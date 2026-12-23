import { computePageGeometry, type PageGeometry, type ScanSettings } from "./scan";
import type { RawPage } from "./readers";
import type { Mark, Scene } from "./layers";
import { prepareMarks } from "./marks";
import { encodeCanvasToBytes, paintScanPage } from "./paint";

export interface RenderRequest {
  bitmap: ImageBitmap;
  marks: Mark<ImageBitmap>[];
  geometry: PageGeometry;
  settings: ScanSettings;
  mime: "image/jpeg" | "image/png";
  quality: number;
}

export type RenderResponse =
  | { type: "done"; image: Blob }
  | { type: "error"; message: string };

/** 不可中断的浏览器操作（例如图片解码）不能挡住取消；调用方负责释放迟到的资源。 */
async function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  const stopped = Promise.withResolvers<never>();
  const cancel = () => stopped.reject(signal.reason);
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([stopped.promise, task]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// 每个线程同时只接收一页；中止时和异常时都要结束等待响应的 Promise。
async function sendPage(
  worker: Worker,
  request: RenderRequest,
  transfer: ImageBitmap[],
  signal: AbortSignal,
) {
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  worker.onmessage = ({ data }: MessageEvent<RenderResponse>) => {
    if (data.type === "done") resolve(data.image);
    else reject(new Error(data.message));
  };
  worker.onerror = worker.onmessageerror = () => reject(new Error("渲染线程异常"));
  try {
    worker.postMessage(request, transfer);
    transfer.length = 0;
    return await abortable(promise, signal);
  } finally {
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
  }
}

type PageReady = (
  index: number,
  geometry: PageGeometry,
  image: Blob | Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
) => Promise<void>;

/** 根据真实页尺寸分配运行中的内存，混合纸幅的 PDF 也只预读有限的待渲染页。 */
export async function renderAllPages(
  pages: readonly RawPage[],
  settings: ScanSettings,
  mime: RenderRequest["mime"],
  quality: number,
  scene: Scene,
  external: AbortSignal,
  onPage: PageReady,
) {
  external.throwIfAborted();
  const parallel =
    typeof Worker === "function" &&
    typeof createImageBitmap === "function" &&
    typeof OffscreenCanvas === "function" &&
    typeof OffscreenCanvas.prototype.convertToBlob === "function";
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const slots = parallel
    ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) - 1), Math.ceil(memory / 2))
    : 1;
  const budget = Math.min(384, memory * 48) * 1024 * 1024;
  let available = budget;
  let released: PromiseWithResolvers<void> | undefined;
  const workers: Worker[] = [];
  const idle: Worker[] = [];
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(external.reason);
  external.addEventListener("abort", cancel, { once: true });
  signal.addEventListener("abort", () => {
    for (const worker of workers) worker.terminate();
    released?.resolve();
  }, { once: true });

  async function render(index: number, geometry: PageGeometry) {
    const source = await pages[index].render(geometry.contentW, signal);
    let sprites: Mark<HTMLCanvasElement>[] = [];
    const transfer: ImageBitmap[] = [];
    const release = () => {
      source.width = 0;
      for (const sprite of sprites) sprite.image.width = 0;
      for (const bitmap of transfer) bitmap.close();
      transfer.length = 0;
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      signal.throwIfAborted();
      sprites = await prepareMarks(scene, index, geometry, settings.dpi);
      signal.throwIfAborted();
      if (!parallel) {
        const canvas = document.createElement("canvas");
        canvas.width = geometry.outW;
        canvas.height = geometry.outH;
        try {
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("当前浏览器无法创建画布上下文");
          paintScanPage(ctx, source, geometry, settings, sprites);
          // encodeCanvasToBytes 的缓冲区来自 Blob.arrayBuffer()，不是共享内存。
          return (await encodeCanvasToBytes(canvas, mime, quality)) as Uint8Array<ArrayBuffer>;
        } finally {
          canvas.width = 0;
        }
      }

      const bitmap = await createImageBitmap(source);
      transfer.push(bitmap);
      const marks: Mark<ImageBitmap>[] = [];
      for (const sprite of sprites) {
        signal.throwIfAborted();
        const image = await createImageBitmap(sprite.image);
        transfer.push(image);
        marks.push({ ...sprite, image });
      }
      signal.throwIfAborted();
      let worker = idle.pop();
      if (!worker) {
        worker = new Worker(new URL("./render.worker.ts", import.meta.url), { type: "module" });
        workers.push(worker);
      }
      const request = {
        bitmap,
        marks,
        geometry: { ...geometry, textMatrix: null },
        settings,
        mime,
        quality,
      };
      const result = sendPage(worker, request, transfer, signal);
      // postMessage 已转交位图；无需等待编码就可释放主线程的源画布。
      return result.then((image) => {
        idle.push(worker);
        return image;
      });
    } finally {
      signal.removeEventListener("abort", release);
      release();
    }
  }

  let next = 0;
  async function run() {
    while (next < pages.length) {
      signal.throwIfAborted();
      const index = next++;
      const page = pages[index];
      await page.prepare?.();
      signal.throwIfAborted();
      const geo = computePageGeometry(page, settings, index);
      // 源画布 + 位图、目标画布 + 像素处理 + 编码。单页超出预算时独占池。
      const cost = Math.min(budget, 8 * geo.contentW * geo.contentH + 12 * geo.outW * geo.outH);
      while (available < cost) {
        released ??= Promise.withResolvers<void>();
        await released.promise;
        signal.throwIfAborted();
      }
      available -= cost;
      try {
        const image = await render(index, geo);
        signal.throwIfAborted();
        await onPage(index, geo, image, signal);
      } catch (error) {
        controller.abort(error);
        throw error;
      } finally {
        available += cost;
        released?.resolve();
        released = undefined;
      }
    }
  }

  try {
    const count = Math.min(pages.length, slots);
    await abortable(Promise.all(Array.from({ length: count }, run)), signal);
  } finally {
    external.removeEventListener("abort", cancel);
    controller.abort();
  }
}

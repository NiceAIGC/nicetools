import { computePageGeometry, type GeometryInput, type ScanSettings } from "./scan";
import type { RawPage } from "./readers";
import { encodeCanvasToBytes, paintScanPage } from "./paint";

export interface RenderRequest {
  type: "render";
  id: number;
  bitmap: ImageBitmap;
  page: GeometryInput;
  settings: ScanSettings;
  pageIndex: number;
  mime: "image/jpeg" | "image/png";
  quality: number;
}

export interface RenderDone {
  type: "done";
  id: number;
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
  outPtW: number;
  outPtH: number;
}

export interface RenderError {
  type: "error";
  id: number;
  message: string;
}

export type RenderResponse = RenderDone | RenderError;

export interface PageOutput {
  bytes: Uint8Array;
  mime: string;
  widthPx: number;
  heightPx: number;
  widthPt: number;
  heightPt: number;
}

export interface RenderProgress {
  done: number;
  total: number;
}

const MAX_WORKERS = 4;

/**
 * 逐页生成扫描位图：源页在主线程渲染，效果与编码放进 Web Worker 池并行处理。
 * 浏览器不支持 OffscreenCanvas 时整体回退到主线程串行渲染。
 */
export async function renderAllPages(
  pages: readonly RawPage[],
  settings: ScanSettings,
  mime: "image/jpeg" | "image/png",
  quality: number,
  onProgress?: (progress: RenderProgress) => void,
): Promise<PageOutput[]> {
  const total = pages.length;
  if (total === 0) return [];
  const results: PageOutput[] = new Array<PageOutput>(total);
  let done = 0;
  const progress = () => {
    done += 1;
    onProgress?.({ done, total });
  };

  const workerCount =
    typeof Worker === "function" && typeof OffscreenCanvas === "function"
      ? Math.min(MAX_WORKERS, total, Math.max(1, (navigator.hardwareConcurrency ?? 4) - 1))
      : 0;

  if (workerCount === 0) {
    for (let index = 0; index < total; index += 1) {
      const page = pages[index];
      const geometry = computePageGeometry(page, settings, index);
      const source = await page.render(geometry.contentW);
      const canvas = document.createElement("canvas");
      canvas.width = geometry.outW;
      canvas.height = geometry.outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("当前浏览器无法创建画布上下文");
      paintScanPage(ctx, source, geometry, settings);
      results[index] = {
        bytes: await encodeCanvasToBytes(canvas, mime, quality),
        mime,
        widthPx: geometry.outW,
        heightPx: geometry.outH,
        widthPt: geometry.outPtW,
        heightPt: geometry.outPtH,
      };
      progress();
    }
    return results;
  }

  const workers = Array.from(
    { length: workerCount },
    () => new Worker(new URL("./render.worker.ts", import.meta.url), { type: "module" }),
  );
  let nextIndex = 0;

  async function runLoop(worker: Worker): Promise<void> {
    const pending = new Map<number, { resolve: (value: RenderDone) => void; reject: (reason: Error) => void }>();
    worker.onmessage = (event: MessageEvent<RenderResponse>) => {
      const response = event.data;
      const job = pending.get(response.id);
      if (!job) return;
      pending.delete(response.id);
      if (response.type === "done") job.resolve(response);
      else job.reject(new Error(response.message));
    };
    worker.onerror = () => {
      const reason = new Error("渲染线程异常");
      for (const job of pending.values()) job.reject(reason);
      pending.clear();
    };

    while (nextIndex < total) {
      const index = nextIndex;
      nextIndex += 1;
      const page = pages[index];
      const geometry = computePageGeometry(page, settings, index);
      const source = await page.render(geometry.contentW);
      const bitmap = await createImageBitmap(source);
      const { promise, resolve, reject } = Promise.withResolvers<RenderDone>();
      pending.set(index, { resolve, reject });
      worker.postMessage(
        {
          type: "render",
          id: index,
          bitmap,
          page: { widthPt: page.widthPt, heightPt: page.heightPt, baseTransform: page.baseTransform },
          settings,
          pageIndex: index,
          mime,
          quality,
        } satisfies RenderRequest,
        [bitmap],
      );
      try {
        const response = await promise;
        results[index] = {
          bytes: response.bytes,
          mime: response.mime,
          widthPx: response.width,
          heightPx: response.height,
          widthPt: response.outPtW,
          heightPt: response.outPtH,
        };
        progress();
      } catch (error) {
        // 出错页的位图可能仍占用内存；主线程引用已随 transfer 释放。
        throw error instanceof Error ? error : new Error(String(error));
      }
    }
  }

  try {
    await Promise.all(workers.map(runLoop));
    return results;
  } finally {
    for (const worker of workers) worker.terminate();
  }
}

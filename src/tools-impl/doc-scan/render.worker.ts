/// <reference lib="webworker" />
import { paintScanPage } from "./paint";
import { computePageGeometry } from "./scan";
import type { RenderRequest, RenderResponse } from "./render-pool";

self.onmessage = (event: MessageEvent<RenderRequest>) => {
  void (async () => {
    const request = event.data;
    try {
      const geometry = computePageGeometry(request.page, request.settings, request.pageIndex);
      const canvas = new OffscreenCanvas(geometry.outW, geometry.outH);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("渲染线程无法创建画布上下文");
      paintScanPage(ctx, request.bitmap, geometry, request.settings);
      const blob = await canvas.convertToBlob({ type: request.mime, quality: request.quality });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      request.bitmap.close();
      const response: RenderResponse = {
        type: "done",
        id: request.id,
        bytes,
        mime: request.mime,
        width: geometry.outW,
        height: geometry.outH,
        outPtW: geometry.outPtW,
        outPtH: geometry.outPtH,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(response, [bytes.buffer]);
    } catch (error) {
      const response: RenderResponse = {
        type: "error",
        id: request.id,
        message: error instanceof Error ? error.message : String(error),
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(response);
    }
  })();
};

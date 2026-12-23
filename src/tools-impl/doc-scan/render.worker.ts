/// <reference lib="webworker" />
import { paintScanPage } from "./paint";
import type { RenderRequest, RenderResponse } from "./render-pool";

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async ({ data }: MessageEvent<RenderRequest>) => {
  const { bitmap, marks, geometry, settings, mime, quality } = data;
  try {
    let canvas: OffscreenCanvas;
    try {
      canvas = new OffscreenCanvas(geometry.outW, geometry.outH);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("渲染线程无法创建画布上下文");
      paintScanPage(ctx, bitmap, geometry, settings, marks);
    } finally {
      bitmap.close();
      marks.forEach((mark) => mark.image.close());
    }
    try {
      const image = await canvas.convertToBlob({ type: mime, quality });
      scope.postMessage({ type: "done", image } satisfies RenderResponse);
    } finally {
      canvas.width = 0;
    }
  } catch (error) {
    scope.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    } satisfies RenderResponse);
  }
};

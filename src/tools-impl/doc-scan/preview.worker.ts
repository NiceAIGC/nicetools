/// <reference lib="webworker" />
import { paintScanPage } from "./paint";
import type { Mark } from "./layers";
import type { PageGeometry, ScanSettings } from "./scan";

export type PreviewJob = {
  source: ImageBitmap;
  geo: PageGeometry;
  settings: ScanSettings;
  marks: Mark<ImageBitmap>[];
};

self.onmessage = ({ data }: MessageEvent<PreviewJob>) => {
  const { source, geo, settings, marks } = data;
  try {
    const canvas = new OffscreenCanvas(geo.outW, geo.outH);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("渲染线程无法创建画布上下文");
    paintScanPage(ctx, source, geo, settings, marks);
    const result = canvas.transferToImageBitmap();
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(result, [result]);
  } finally {
    source.close();
    for (const mark of marks) mark.image.close();
  }
};

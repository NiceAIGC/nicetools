import type { PreviewFrame } from "./preview-cache";
import type { Point } from "./preview-transform";

export type Mode = "原文" | "编辑预览" | "并排对比";
export type View = { zoom: "page" | "width" | number; origin?: Point };
export type Size = { width: number; height: number };
export type Camera = {
  source: Point & Size;
  paper: Point & Size;
  viewport: Size;
  scale: number;
  fit: number;
  origin: Point;
  gap: number;
};

// At 100% a physical inch is 96 CSS pixels, independent of the raster detail tier.
export function cameraFor(frame: PreviewFrame, mode: Mode, view: View, viewport: Size): Camera {
  const { width, height } = viewport;
  const { page, geo } = frame;
  const paperW = geo.outPtW * 96 / 72;
  const paperH = geo.outPtH * 96 / 72;
  const sourceW = mode === "并排对比" ? paperW : page.widthPt * 96 / 72;
  const sourceH = sourceW * page.heightPt / page.widthPt;
  const gap = mode === "并排对比" ? 12 : 0;
  const w = mode === "原文" ? sourceW : mode === "并排对比" ? sourceW + paperW : paperW;
  const h = mode === "原文" ? sourceH : mode === "并排对比" ? Math.max(paperH, sourceH) : paperH;
  const fitWidth = Math.max(1, width - gap - 24) / w;
  const fit = Math.min(fitWidth, Math.max(1, height - 24) / h);
  const scale = view.zoom === "page" ? fit : view.zoom === "width" ? fitWidth : view.zoom;
  const contentW = w * scale + gap, contentH = h * scale;
  const x = (width - contentW) / 2;
  const y = (height - contentH) / 2;
  const origin = view.origin ? {
    x: Math.max(24 - contentW, Math.min(width - 24, view.origin.x)),
    y: Math.max(24 - contentH, Math.min(height - 24, view.origin.y)),
  } : { x, y: Math.max(12, y) };
  return {
    source: { ...origin, width: sourceW * scale, height: sourceH * scale },
    paper: {
      x: origin.x + (gap ? sourceW * scale + gap : 0), y: origin.y,
      width: paperW * scale, height: paperH * scale,
    },
    viewport, scale, fit, origin, gap,
  };
}

// Preserve the exact page point under the wheel pointer or the moving pinch midpoint.
export function zoomAt(camera: Camera, desired: number, from?: Point, to = from): View {
  const { origin, viewport, scale, gap, paper, fit } = camera;
  const zoom = Math.max(Math.min(0.05, fit), Math.min(Math.max(6, fit), desired));
  const pivot = from ?? { x: viewport.width / 2, y: viewport.height / 2 };
  const target = to ?? pivot;
  const offset = pivot.x >= paper.x ? gap : 0;
  return { zoom, origin: {
    x: target.x - (pivot.x - origin.x - offset) * zoom / scale - offset,
    y: target.y - (pivot.y - origin.y) * zoom / scale,
  } };
}

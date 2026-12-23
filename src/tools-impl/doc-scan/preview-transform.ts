import { frame as layerFrame } from "./layers";
import type { Box, Watermark } from "./layers";
import { checkSpriteSize, layoutMark, markSprite } from "./marks";
import type { PreviewRow } from "./PreviewLayers";
import type { PreviewFrame } from "./preview-cache";

export type Point = { x: number; y: number };
export type Handle = "move" | "resize" | "rotate";
export type Transform = {
  start: Point;
  box: Box;
  row: PreviewRow;
  handle: Handle;
};
export type Draft = {
  patch: Partial<Watermark>;
  mark: PreviewRow["mark"];
  box: Box;
  guides: Partial<Point>;
  label: string;
};

export function closestBox(boxes: Box[], point: Point) {
  let closest: Box | undefined;
  let distance = Infinity;
  for (const box of boxes) {
    const d = (box.x - point.x) ** 2 + (box.y - point.y) ** 2;
    if (d < distance) {
      closest = box;
      distance = d;
    }
  }
  return closest;
}

export function hitTest(rows: PreviewRow[], point: Point) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const boxes = row.mark.boxes;
    for (let j = boxes.length - 1; j >= 0; j--) {
      const box = boxes[j];
      const dx = point.x - box.x, dy = point.y - box.y;
      const c = Math.cos(box.angle), s = Math.sin(box.angle);
      if (Math.abs(dx * c + dy * s) <= box.w / 2 && Math.abs(dy * c - dx * s) <= box.h / 2)
        return { row, box };
    }
  }
}

export function extents({ w, h, angle }: Pick<Box, "w" | "h" | "angle">) {
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  return { x: (w * c + h * s) / 2, y: (h * c + w * s) / 2 };
}

function snap(value: number, half: number, length: number, threshold: number) {
  const middle = length / 2;
  if (Math.abs(value - middle) < threshold) return { value: middle, guide: middle };
  if (Math.abs(value - half) < threshold) return { value: half, guide: 0 };
  if (Math.abs(value + half - length) < threshold) return { value: length - half, guide: length };
  return { value, guide: undefined };
}

// Rebase a tile lattice on the clicked repeat, not the repeat nearest page center.
// At a clipped edge use an equivalent in-frame anchor, including the half-cell stagger.
function tileOrigin(x: number, y: number, width: number, height: number,
  bounds: Point, style: Watermark, dpi: number) {
  const pitchX = bounds.x * 2 + style.gapX * dpi / 25.4;
  const pitchY = bounds.y * 2 + style.gapY * dpi / 25.4;
  const row = y < 0 ? Math.ceil(-y / pitchY) : y > height ? -Math.ceil((y - height) / pitchY) : 0;
  y += row * pitchY;
  if (style.stagger && row % 2) x += pitchX / 2;
  if (x < 0) x += Math.ceil(-x / pitchX) * pitchX;
  else if (x > width) x -= Math.ceil((x - width) / pitchX) * pitchX;
  return { x, y };
}

export function transformMark(
  { start, row, box, handle }: Transform,
  point: Point,
  { geo, settings: { dpi } }: PreviewFrame,
  threshold: number,
  shift: boolean,
): Draft | undefined {
  const style = row.layer.style;
  const patch: Partial<Watermark> = {};
  const guides: Partial<Point> = {};
  const target = { x: box.x, y: box.y };
  if (handle === "move") {
    const half = extents(box);
    const x = snap(box.x + point.x - start.x, half.x, geo.outW, threshold);
    const y = snap(box.y + point.y - start.y, half.y, geo.outH, threshold);
    target.x = x.value;
    target.y = y.value;
    guides.x = x.guide;
    guides.y = y.guide;
  } else if (handle === "rotate") {
    const delta = Math.atan2(point.y - box.y, point.x - box.x) - Math.atan2(start.y - box.y, start.x - box.x);
    const angle = style.angle + delta * 180 / Math.PI;
    const stop = Math.round(angle / 15) * 15;
    const snapped = threshold && (shift || Math.abs(angle - stop) < 3) ? stop : Math.round(angle);
    patch.angle = ((snapped + 540) % 360) - 180;
  } else {
    const scale = Math.hypot(point.x - box.x, point.y - box.y) /
      Math.max(1, Math.hypot(start.x - box.x, start.y - box.y));
    if (row.layer.asset.graphic) patch.width = Math.max(1, Math.min(400, Math.round(style.width * scale * 10) / 10));
    if (row.text.trim()) patch.pt = Math.max(6, Math.min(150, Math.round(style.pt * scale)));
  }
  const layer = { ...row.layer, style: { ...style, ...patch } };
  let sprite = row.sprite;
  if (handle === "resize") {
    if (row.text.trim()) {
      sprite = markSprite(layer, row.text, dpi, row.image);
    } else {
      const ratio = layer.style.width / style.width;
      sprite = { canvas: sprite.canvas, w: sprite.w * ratio, h: sprite.h * ratio };
      checkSpriteSize(sprite.w, sprite.h);
    }
  }
  if (handle === "move" || style.pattern === "tile") {
    const { angle, w, h } = layerFrame(geo, style.stage);
    const c = Math.cos(angle), s = Math.sin(angle);
    const tile = style.pattern === "tile";
    const dx = target.x - (tile ? geo.outW / 2 : box.x);
    const dy = target.y - (tile ? geo.outH / 2 : box.y);
    let x = (tile ? 0.5 : style.x) * w + dx * c + dy * s;
    let y = (tile ? 0.5 : style.y) * h + dy * c - dx * s;
    if (tile && (x < 0 || y < 0 || x > w || y > h)) {
      const bounds = extents({ ...sprite, angle: layer.style.angle * Math.PI / 180 });
      ({ x, y } = tileOrigin(x, y, w, h, bounds, layer.style, dpi));
    }
    layer.style.x = patch.x = Math.min(1, Math.max(0, x / w));
    layer.style.y = patch.y = Math.min(1, Math.max(0, y / h));
  }
  const mark = layoutMark(layer, sprite, geo, dpi);
  const active = closestBox(mark.boxes, target);
  if (!active) return;
  if (Math.abs(active.x - target.x) > 0.5) guides.x = undefined;
  if (Math.abs(active.y - target.y) > 0.5) guides.y = undefined;
  const label = handle === "rotate" ? `${patch.angle}°` : handle === "move"
    ? `X ${(active.x * 100 / geo.outW).toFixed(1)}% · Y ${(active.y * 100 / geo.outH).toFixed(1)}%`
    : `${(active.w * 25.4 / dpi).toFixed(1)} × ${(active.h * 25.4 / dpi).toFixed(1)} mm${patch.pt ? ` · ${patch.pt} pt` : ""}`;
  return { patch, mark, box: active, guides, label };
}

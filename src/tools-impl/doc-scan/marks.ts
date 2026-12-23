import { drawStrokes } from "./ink";
import { expandText, positions } from "./layers";
import type { Graphic, Layer, Mark, Scene } from "./layers";
import type { PageGeometry } from "./scan";

const images = new WeakMap<Graphic, Promise<HTMLImageElement>>();
const families = {
  sans: "sans-serif",
  serif: "SimSun, serif",
  kai: "KaiTi, STKaiti, cursive",
  mono: "monospace",
};

export function decodeGraphic(g: Graphic) {
  let ready = images.get(g);
  if (!ready) {
    if (!g.png.startsWith("data:image/png;base64,"))
      return Promise.reject<HTMLImageElement>(new Error("请使用有效的透明 PNG 素材"));
    const image = new Image();
    image.src = g.png;
    ready = image.decode().then(() => image);
    images.set(g, ready);
  }
  return ready;
}

export type Sprite = { canvas: HTMLCanvasElement; w: number; h: number };

export function checkSpriteSize(w: number, h: number) {
  if (
    !Number.isFinite(w + h) ||
    w < 1 ||
    h < 1 ||
    w > 16384 ||
    h > 16384 ||
    w * h > 16_000_000
  )
    throw new Error("素材尺寸异常，请缩小图片或缩短水印文字");
}

// Keep fractional bounds: quantizing a sprite to canvas pixels must not shift a repeated pattern.
export function markSprite(
  layer: Layer,
  text: string,
  dpi: number,
  image: HTMLImageElement | undefined,
): Sprite {
  const s = layer.style,
    g = layer.asset.graphic;
  if (!text.trim() && !g) throw new Error("请填写水印文字或变量");
  const lines = text.trim() ? text.split("\n") : [];
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const size = (s.pt * dpi) / 72;
  const font = `${s.italic ? "italic " : ""}${s.bold ? "bold " : ""}${size}px ${families[s.font]}`;
  ctx.font = font;
  const iw = g ? (s.width * dpi) / 25.4 : 0,
    ih = g ? (iw * g.height) / g.width : 0;
  const textW = lines.reduce(
    (max, line) => Math.max(max, ctx.measureText(line).width + size * 0.45),
    0,
  );
  const w = Math.max(iw, textW),
    h = ih + size * s.leading * lines.length;
  checkSpriteSize(w, h);
  canvas.width = Math.ceil(w);
  canvas.height = Math.ceil(h);
  if (g?.strokes?.length) {
    ctx.save();
    ctx.translate((w - iw) / 2, 0);
    ctx.scale(iw / g.width, ih / g.height);
    drawStrokes(ctx, g.strokes);
    ctx.restore();
  } else if (image) {
    ctx.drawImage(image, (w - iw) / 2, 0, iw, ih);
  }
  ctx.font = font;
  ctx.fillStyle = s.color;
  ctx.textAlign = s.align;
  ctx.textBaseline = "middle";
  const x =
    s.align === "left"
      ? size * 0.22
      : s.align === "right"
        ? w - size * 0.22
        : w / 2;
  lines.forEach((line, i) =>
    ctx.fillText(line, x, ih + (i + 0.5) * size * s.leading),
  );
  return { canvas, w, h };
}

export function layoutMark(
  layer: Layer,
  sprite: Sprite,
  geo: PageGeometry,
  dpi: number,
): Mark<HTMLCanvasElement> {
  return {
    image: sprite.canvas,
    stage: layer.style.stage,
    opacity: layer.style.opacity / 100,
    boxes: positions(layer, geo, sprite.w, sprite.h, dpi),
  };
}

// Rasterize only the small transparent sprite on the UI thread. Worker fonts need not match the page.
export async function prepareMarks(
  scene: Scene,
  index: number,
  geo: PageGeometry,
  dpi: number,
) {
  const sheet = scene.sheets[index];
  const result: Mark<HTMLCanvasElement>[] = [];
  for (const layer of scene.layers) {
    if (layer.hidden || !layer.targets.has(sheet.page)) continue;
    const g = layer.asset.graphic;
    const image = g && !g.strokes?.length ? await decodeGraphic(g) : undefined;
    const sprite = markSprite(layer, expandText(layer.style, scene, sheet), dpi, image);
    result.push(layoutMark(layer, sprite, geo, dpi));
  }
  return result;
}

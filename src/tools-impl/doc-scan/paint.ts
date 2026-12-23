import type { Mark } from "./layers";
import type { PageGeometry, ScanSettings } from "./scan";

type AnyCanvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * 把一页源内容绘制成带扫描质感的位图（几何适配 + 滤镜 + 逐像素做旧）。
 * 主线程与 Web Worker 共用：预览、导出走同一份代码，保证所见即所得。
 */
export function paintScanPage(
  ctx: AnyCanvas2D,
  source: CanvasImageSource,
  geo: PageGeometry,
  settings: ScanSettings,
  marks: Mark<CanvasImageSource>[],
): void {
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, geo.outW, geo.outH);

  ctx.save();
  ctx.translate(geo.outW / 2, geo.outH / 2);
  ctx.scale(geo.fitScale, geo.fitScale);
  ctx.rotate(geo.angleRad);
  ctx.translate(-geo.contentW / 2, -geo.contentH / 2);
  if (settings.blur > 0) {
    ctx.filter = `blur(${(settings.blur * settings.dpi) / 96}px)`;
  }
  ctx.drawImage(source, 0, 0, geo.contentW, geo.contentH);
  ctx.filter = "none";
  if (settings.border) {
    ctx.strokeStyle = "rgba(0, 0, 0, 0.18)";
    ctx.lineWidth = Math.max(1, Math.round(geo.outW * 0.0015));
    ctx.strokeRect(0, 0, geo.contentW, geo.contentH);
  }
  ctx.restore();

  // The first pass goes through the scanner. Color and final-paper overlays stay in RGBA until compositing.
  for (const stage of ["scan", "color", "after"] as const) {
    for (const mark of marks) {
      if (mark.stage === stage) paintMark(ctx, mark, settings);
    }
    if (stage === "scan") applyPixelPass(ctx, geo, settings);
  }
}

// Live overlays share the export transform, but defer scanner effects until release.
export function paintMark(
  ctx: AnyCanvas2D,
  mark: Mark<CanvasImageSource>,
  settings?: ScanSettings,
) {
  ctx.save();
  ctx.globalAlpha = mark.opacity;
  if (mark.stage === "scan" && settings?.blur)
    ctx.filter = `blur(${(settings.blur * settings.dpi) / 96}px)`;
  for (const { x, y, w, h, angle } of mark.boxes) {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    ctx.setTransform(c, s, -s, c, x, y);
    ctx.drawImage(mark.image, -w / 2, -h / 2, w, h);
  }
  ctx.restore();
}

/**
 * 逐像素做旧：灰度/黑白、亮度、对比度、泛黄、噪点。
 * 与 CSS filter 等价（grayscale → brightness → contrast 顺序），保证和旧版观感一致；
 * 整页统一处理（含留白），更接近真实纸张老化。
 */
function applyPixelPass(
  ctx: AnyCanvas2D,
  geo: PageGeometry,
  settings: ScanSettings,
): void {
  const needsPass =
    settings.mode !== "color" ||
    settings.brightness !== 1 ||
    settings.contrast !== 1 ||
    settings.yellowish > 0 ||
    settings.noise > 0;
  if (!needsPass) return;

  const image = ctx.getImageData(0, 0, geo.outW, geo.outH);
  const data = image.data;
  const gray = settings.mode === "gray";
  const blackAndWhite = settings.mode === "bw";
  const brightness = settings.brightness;
  const contrast = settings.contrast;
  const yellowish = settings.yellowish;
  const noise = settings.noise * 90;

  for (let i = 0; i < data.length; i += 4) {
    let red = data[i];
    let green = data[i + 1];
    let blue = data[i + 2];
    if (gray) {
      const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      red = luma;
      green = luma;
      blue = luma;
    }
    red = (red * brightness - 128) * contrast + 128;
    green = (green * brightness - 128) * contrast + 128;
    blue = (blue * brightness - 128) * contrast + 128;
    if (yellowish > 0) {
      red = red * (1 - yellowish) + (red * 1.05 + 14) * yellowish;
      green = green * (1 - yellowish) + (green * 1.01 + 9) * yellowish;
      blue = blue * (1 - yellowish) + blue * 0.88 * yellowish;
    }
    if (noise > 0) {
      const offset = (Math.random() - 0.5) * noise;
      red += offset;
      green += offset;
      blue += offset;
    }
    if (blackAndWhite) {
      const shade = 0.299 * red + 0.587 * green + 0.114 * blue > 148 ? 255 : 0;
      red = shade;
      green = shade;
      blue = shade;
    }
    data[i] = red < 0 ? 0 : red > 255 ? 255 : red;
    data[i + 1] = green < 0 ? 0 : green > 255 ? 255 : green;
    data[i + 2] = blue < 0 ? 0 : blue > 255 ? 255 : blue;
  }
  ctx.putImageData(image, 0, 0);
}

/** 主线程兜底路径的画布编码；Worker 内直接用 convertToBlob。 */
export async function encodeCanvasToBytes(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  mime: "image/jpeg" | "image/png",
  quality: number,
): Promise<Uint8Array> {
  let blob: Blob;
  if (canvas instanceof HTMLCanvasElement) {
    const { promise, resolve } = Promise.withResolvers<Blob | null>();
    canvas.toBlob(resolve, mime, quality);
    const result = await promise;
    if (!result) throw new Error("图片编码失败");
    blob = result;
  } else {
    blob = await canvas.convertToBlob({ type: mime, quality });
  }
  return new Uint8Array(await blob.arrayBuffer());
}

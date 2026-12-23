import type { Graphic, Stroke } from "./layers";

export type Crop = [left: number, top: number, right: number, bottom: number];
export const wholeImage: Crop = [0, 0, 1, 1];
export const imageTypes = "image/png,image/jpeg,image/webp";
export const checker = {
  backgroundColor: "#fff",
  backgroundImage: "repeating-conic-gradient(#d9dde3 0% 25%, #fff 0% 50%)",
  backgroundSize: "16px 16px",
};

export function canvasOf(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function artBounds(data: ImageData) {
  const { width, height, data: pixels } = data;
  let left = width,
    top = height,
    right = -1,
    bottom = -1;
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!pixels[i]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return right < 0 ? null : { left, top, right: right + 1, bottom: bottom + 1 };
}

function revisionCanvas(
  canvas: HTMLCanvasElement,
  left: number,
  top: number,
  width: number,
  height: number,
) {
  if (
    left === 0 &&
    top === 0 &&
    width === canvas.width &&
    height === canvas.height
  )
    return canvas;
  const out = canvasOf(width, height);
  out
    .getContext("2d")!
    .drawImage(canvas, left, top, width, height, 0, 0, width, height);
  return out;
}

async function encode(
  canvas: HTMLCanvasElement,
  strokes?: Stroke[],
): Promise<Graphic> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("无法生成素材图片。");
  const png = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("无法生成素材图片。"));
    reader.readAsDataURL(blob);
  });
  return {
    png,
    width: canvas.width,
    height: canvas.height,
    ...(strokes ? { strokes } : {}),
  };
}

export async function encodeTrimmed(
  canvas: HTMLCanvasElement,
  strokes?: Stroke[],
) {
  const bounds = artBounds(
    canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height),
  );
  if (!bounds) return null;
  let { left, top, right, bottom } = bounds;
  // Keep vector coordinates in range even if a very thin mark does not cover its last pixel.
  if (strokes)
    for (const stroke of strokes)
      for (const [x, y] of stroke.points) {
        left = Math.min(left, Math.floor(x));
        top = Math.min(top, Math.floor(y));
        right = Math.max(right, Math.ceil(x));
        bottom = Math.max(bottom, Math.ceil(y));
      }
  return encode(
    revisionCanvas(canvas, left, top, right - left, bottom - top),
    strokes?.map((stroke) => ({
      ...stroke,
      points: stroke.points.map(([x, y, pressure]) => [
        x - left,
        y - top,
        pressure,
      ]),
    })),
  );
}

async function hasAlpha(image: HTMLImageElement, signal: AbortSignal) {
  // Check actual decoded pixels, including tiny transparent areas lost in reduced previews.
  const { naturalWidth: width, naturalHeight: height } = image;
  const tile = canvasOf(Math.min(1024, width), Math.min(1024, height));
  const ctx = tile.getContext("2d", { willReadFrequently: true })!;
  ctx.globalCompositeOperation = "copy";
  for (let y = 0; y < height; y += tile.height) {
    for (let x = 0; x < width; x += tile.width) {
      signal.throwIfAborted();
      const w = Math.min(tile.width, width - x),
        h = Math.min(tile.height, height - y);
      ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
    }
    if (y + tile.height < height)
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return false;
}

export async function decodeStudioImage(file: File, signal: AbortSignal) {
  if (file.size > 5 * 1024 * 1024) throw new Error("图片文件不能超过 5 MB。");
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const signature = String.fromCharCode(...bytes);
  const jpeg = signature.startsWith("\xff\xd8\xff");
  if (
    !signature.startsWith("\x89PNG\r\n\x1a\n") &&
    !jpeg &&
    !(signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP")
  ) {
    throw new Error("请选择 PNG、JPG 或 WebP 图片。");
  }
  signal.throwIfAborted();
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new Error("无法读取这张图片，请换一张图片重试。");
    });
    signal.throwIfAborted();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width * height > 24_000_000)
      throw new Error("图片像素不能超过 2400 万。");
    // Stay within the server PNG side and area limits, retaining the maximum permitted resolution.
    const scale = Math.min(
      1,
      4096 / Math.max(width, height),
      Math.sqrt((4 * 1024 * 1024) / (width * height)),
    );
    const full = canvasOf(
      Math.max(1, Math.floor(width * scale)),
      Math.max(1, Math.floor(height * scale)),
    );
    full.getContext("2d")!.drawImage(image, 0, 0, full.width, full.height);
    const lowScale = Math.min(1, 480 / Math.max(full.width, full.height));
    const low =
      lowScale === 1
        ? full
        : canvasOf(
            Math.max(1, Math.round(full.width * lowScale)),
            Math.max(1, Math.round(full.height * lowScale)),
          );
    if (low !== full)
      low.getContext("2d")!.drawImage(full, 0, 0, low.width, low.height);
    const pixels = low
      .getContext("2d")!
      .getImageData(0, 0, low.width, low.height).data;
    const alpha = !jpeg && (await hasAlpha(image, signal));
    let edges = 0,
      whiteEdges = 0,
      ink = 0;
    const borderX = Math.max(1, Math.round(low.width * 0.04));
    const borderY = Math.max(1, Math.round(low.height * 0.04));
    for (let y = 0, i = 0; y < low.height; y++)
      for (let x = 0; x < low.width; x++, i += 4) {
        const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
        if (min < 195) ink++;
        if (
          x < borderX ||
          y < borderY ||
          x >= low.width - borderX ||
          y >= low.height - borderY
        ) {
          edges++;
          if (min >= 225) whiteEdges++;
        }
      }
    return {
      full,
      low,
      alpha,
      recommend:
        !alpha &&
        whiteEdges / edges >= 0.85 &&
        ink > 0 &&
        ink / (low.width * low.height) < 0.45,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export type StudioImage = Awaited<ReturnType<typeof decodeStudioImage>>;
export type ImageEdits = {
  rotation: number;
  saturation: number;
  white: boolean;
  threshold: number;
  crop: Crop;
};
export const originalEdits: ImageEdits = {
  rotation: 0,
  saturation: 100,
  white: false,
  threshold: 30,
  crop: wholeImage,
};

export function renderStudioImage(
  canvas: HTMLCanvasElement,
  source: HTMLCanvasElement,
  edits: ImageEdits,
  original = false,
) {
  const { rotation, saturation, white, threshold } = edits;
  const turn = rotation % 180 !== 0;
  const width = turn ? source.height : source.width;
  const height = turn ? source.width : source.height;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  ctx.restore();
  if (original || (!white && saturation === 100)) return;

  const data = ctx.getImageData(0, 0, width, height);
  const pixels = data.data;
  const chroma = saturation / 100;
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue;
    if (chroma !== 1) {
      const gray =
        (pixels[i] * 0.213 + pixels[i + 1] * 0.715 + pixels[i + 2] * 0.072) *
        (1 - chroma);
      pixels[i] = gray + pixels[i] * chroma;
      pixels[i + 1] = gray + pixels[i + 1] * chroma;
      pixels[i + 2] = gray + pixels[i + 2] * chroma;
    }
    if (!white) continue;
    const coverage = Math.min(
      1,
      Math.max(
        0,
        (255 - Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) - threshold) /
          64,
      ),
    );
    if (coverage === 1) continue;
    pixels[i + 3] = Math.round(pixels[i + 3] * coverage);
    if (pixels[i + 3])
      for (let c = i; c < i + 3; c++)
        pixels[c] = 255 - (255 - pixels[c]) / coverage;
  }
  ctx.putImageData(data, 0, 0);
}

export function confirmStudioImage(
  source: StudioImage,
  edits: ImageEdits,
  direct: boolean,
) {
  const unchanged = !edits.rotation && edits.saturation === 100 && !edits.white;
  const canvas = unchanged || direct ? source.full : canvasOf(1, 1);
  if (canvas !== source.full) renderStudioImage(canvas, source.full, edits);
  const [l, t, r, b] = direct ? wholeImage : edits.crop;
  const left = Math.min(canvas.width - 1, Math.floor(l * canvas.width));
  const top = Math.min(canvas.height - 1, Math.floor(t * canvas.height));
  const cropped = revisionCanvas(
    canvas,
    left,
    top,
    Math.ceil(r * canvas.width) - left,
    Math.ceil(b * canvas.height) - top,
  );
  // Keep the chosen crop. Only auto-trim when white removal creates transparent margins.
  if (!direct && edits.white) return encodeTrimmed(cropped);
  const pixels = cropped
    .getContext("2d")!
    .getImageData(0, 0, cropped.width, cropped.height).data;
  for (let i = 3; i < pixels.length; i += 4)
    if (pixels[i]) return encode(cropped);
  return null;
}

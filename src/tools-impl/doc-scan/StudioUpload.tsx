import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { Button, Checkbox, Slider } from "@heroui/react";
import {
  checker,
  decodeStudioImage,
  imageTypes,
  originalEdits,
  renderStudioImage,
  wholeImage,
} from "./studio-image";
import type { Crop, StudioImage } from "./studio-image";

type Background = "checker" | "dark" | "document" | "original";
const backgrounds: Record<Background, string> = {
  checker: "透明棋盘",
  dark: "深色",
  document: "文档效果",
  original: "原图对照",
};

export function useStudioUpload(
  initialFile: File | undefined,
  onError: (message: string) => void,
) {
  const [file, setFile] = useState<File>();
  const [source, setSource] = useState<StudioImage>();
  const [edits, setEdits] = useState(originalEdits);
  const [background, setBackground] = useState<Background>("checker");
  const [cropMode, setCropMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const decode = useRef<AbortController | null>(null);

  function restore() {
    setEdits(originalEdits);
    setBackground("checker");
    setCropMode(false);
    onError("");
  }

  function chooseFile(next: File) {
    decode.current?.abort();
    const controller = new AbortController();
    decode.current = controller;
    onError("");
    setLoading(true);
    void decodeStudioImage(next, controller.signal)
      .then(
        (image) => {
          if (controller.signal.aborted) return;
          restore();
          setFile(next);
          setSource(image);
        },
        (cause: unknown) => {
          if (!controller.signal.aborted)
            onError(cause instanceof Error ? cause.message : "无法读取图片。");
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  }

  useEffect(() => {
    if (initialFile) chooseFile(initialFile);
    return () => decode.current?.abort();
    // A workspace drop replaces the current image; selecting a file locally does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  return {
    file,
    source,
    edits,
    setEdits,
    background,
    setBackground,
    cropMode,
    setCropMode,
    loading,
    chooseFile,
    restore,
  };
}

type Upload = ReturnType<typeof useStudioUpload>;
type Handle = "move" | "tl" | "tr" | "bl" | "br";
const corners = ["tl", "tr", "bl", "br"] as const;
const cornerLabels = { tl: "左上", tr: "右上", bl: "左下", br: "右下" };
const handleStyles = {
  tl: "left-0 top-0 cursor-nwse-resize",
  tr: "right-0 top-0 cursor-nesw-resize",
  bl: "left-0 bottom-0 cursor-nesw-resize",
  br: "right-0 bottom-0 cursor-nwse-resize",
};
const clamp = (x: number, min: number, max: number) =>
  Math.min(max, Math.max(min, x));
const arrows: Record<string, [number, number] | undefined> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function adjust(crop: Crop, handle: Handle, dx: number, dy: number): Crop {
  const [l, t, r, b] = crop;
  if (handle === "move") {
    const x = clamp(dx, -l, 1 - r),
      y = clamp(dy, -t, 1 - b);
    return [l + x, t + y, r + x, b + y];
  }
  const left = handle.endsWith("l"),
    top = handle.startsWith("t");
  return [
    left ? clamp(l + dx, 0, r - 0.03) : l,
    top ? clamp(t + dy, 0, b - 0.03) : t,
    left ? r : clamp(r + dx, l + 0.03, 1),
    top ? b : clamp(b + dy, t + 0.03, 1),
  ];
}

export function StudioUpload({
  upload,
  onDirect,
  busy,
}: {
  upload: Upload;
  onDirect: () => void;
  busy: boolean;
}) {
  const {
    file,
    source,
    edits,
    setEdits,
    background,
    setBackground,
    cropMode,
    setCropMode,
    loading,
    chooseFile,
    restore,
  } = upload;
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    handle: Handle;
    id: number;
    x: number;
    y: number;
    crop: Crop;
    width: number;
    height: number;
  } | null>(null);
  const { crop, rotation, saturation, threshold, white } = edits;
  const original = background === "original";
  const changedCrop = crop.some(
    (value, i) => Math.abs(value - wholeImage[i]) > 1e-8,
  );

  useEffect(() => {
    if (!source) return;
    const frame = requestAnimationFrame(() => {
      const node = canvas.current;
      if (!node) return;
      renderStudioImage(
        node,
        source.low,
        { ...originalEdits, rotation, saturation, threshold, white },
        original,
      );
      if (background === "document") {
        const ctx = node.getContext("2d")!;
        ctx.save();
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "#52525b";
        const size = Math.max(4, Math.min(node.width / 16, node.height / 5));
        ctx.font = `${size}px sans-serif`;
        for (let y = size; y < node.height + size; y += size * 1.7)
          ctx.fillText("签字盖章处  ·  申请材料示例  ·  负责人", 0, y);
        ctx.restore();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [source, rotation, saturation, threshold, white, original, background]);

  function startCrop(event: PointerEvent<HTMLElement>, handle: Handle) {
    if (busy || !event.isPrimary || event.button !== 0 || drag.current) return;
    const rect = surface.current!.getBoundingClientRect();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      handle,
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      crop,
      width: rect.width,
      height: rect.height,
    };
  }
  function moveCrop(event: PointerEvent<HTMLElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const next = adjust(
      current.crop,
      current.handle,
      (event.clientX - current.x) / current.width,
      (event.clientY - current.y) / current.height,
    );
    setEdits((prev) => ({ ...prev, crop: next }));
  }
  function finishCrop(event: PointerEvent<HTMLElement>) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }
  function rotate() {
    const [l, t, r, b] = crop;
    setEdits({
      ...edits,
      rotation: (rotation + 90) % 360,
      crop: [1 - b, l, 1 - t, r],
    });
  }

  const landscape = rotation % 180 !== 0;
  const w = source ? (landscape ? source.low.height : source.low.width) : 1;
  const h = source ? (landscape ? source.low.width : source.low.height) : 1;
  return (
    <section className="grid min-w-0 gap-3">
      <label
        className="grid cursor-pointer place-items-center rounded-xl border-2 border-dashed px-3 py-3 text-center text-sm text-default-600 focus-within:outline focus-within:outline-primary"
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const next = e.dataTransfer.files[0];
          if (next && !busy) chooseFile(next);
        }}
      >
        <span className="max-w-full truncate">
          {file ? `更换图片 · ${file.name}` : "选择或拖入图片"}
        </span>
        <span className="text-xs text-default-500">
          PNG / JPG / WebP · 最大 5 MB
        </span>
        <input
          className="sr-only"
          type="file"
          accept={imageTypes}
          disabled={busy}
          onChange={(e) => {
            const next = e.currentTarget.files?.[0];
            if (next) chooseFile(next);
            e.currentTarget.value = "";
          }}
        />
      </label>
      {loading && (
        <p role="status" className="text-sm text-default-500">
          正在读取图片…
        </p>
      )}
      {source && (
        <>
          <p className="text-sm text-default-600">
            {source.alpha
              ? "检测到透明像素，默认保留原有透明度。"
              : source.recommend
                ? "检测到浅色纸底，建议去白。"
                : "未检测到透明像素，将保留原图背景。"}
          </p>
          {source.recommend && !white && (
            <Button
              size="sm"
              variant="flat"
              color="primary"
              className="justify-self-start"
              onPress={() => {
                setEdits((prev) => ({ ...prev, white: true }));
                setBackground("checker");
              }}
            >
              一键去白底
            </Button>
          )}
          {source.alpha && (
            <Button
              size="sm"
              variant="flat"
              color="primary"
              className="justify-self-start"
              isDisabled={loading || busy}
              onPress={onDirect}
            >
              直接使用原图透明度
            </Button>
          )}
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="预览背景"
          >
            {(Object.keys(backgrounds) as Background[]).map((item) => (
              <Button
                key={item}
                size="sm"
                aria-pressed={background === item}
                variant={background === item ? "solid" : "flat"}
                onPress={() => setBackground(item)}
              >
                {backgrounds[item]}
              </Button>
            ))}
          </div>
          <div
            className="grid min-h-36 place-items-center overflow-hidden rounded-xl border border-default-200 p-4"
            style={
              background === "dark"
                ? { background: "#18181b" }
                : background === "checker"
                  ? checker
                  : { background: "#fff" }
            }
          >
            <div
              ref={surface}
              className="relative max-w-full overflow-hidden"
              style={{
                width: `min(100%, ${Math.min(Math.max(200, w), 640, (260 * w) / h)}px)`,
                aspectRatio: `${w}/${h}`,
              }}
            >
              <canvas
                ref={canvas}
                aria-label={original ? "原图对照" : "处理后图片预览"}
                className="absolute inset-0 size-full"
              />
              {(cropMode || changedCrop) && (
                <div
                  aria-label="移动裁剪范围"
                  tabIndex={cropMode ? 0 : undefined}
                  className={`absolute border border-white shadow-[0_0_0_100vmax_#0008] ${cropMode ? "touch-none cursor-move" : "pointer-events-none"}`}
                  style={{
                    left: `${crop[0] * 100}%`,
                    top: `${crop[1] * 100}%`,
                    width: `${(crop[2] - crop[0]) * 100}%`,
                    height: `${(crop[3] - crop[1]) * 100}%`,
                  }}
                  onPointerDown={
                    cropMode ? (e) => startCrop(e, "move") : undefined
                  }
                  onPointerMove={moveCrop}
                  onPointerUp={finishCrop}
                  onLostPointerCapture={finishCrop}
                  onKeyDown={(e) => {
                    const delta = arrows[e.key];
                    if (!delta || !cropMode) return;
                    e.preventDefault();
                    const step = e.shiftKey ? 0.05 : 0.01;
                    setEdits((prev) => ({
                      ...prev,
                      crop: adjust(
                        prev.crop,
                        "move",
                        delta[0] * step,
                        delta[1] * step,
                      ),
                    }));
                  }}
                >
                  {cropMode &&
                    corners.map((handle) => (
                      <button
                        type="button"
                        key={handle}
                        aria-label={`调整裁剪${cornerLabels[handle]}角`}
                        className={`absolute grid size-8 place-items-center touch-none ${handleStyles[handle]}`}
                        onPointerDown={(e) => startCrop(e, handle)}
                        onKeyDown={(e) => {
                          const delta = arrows[e.key];
                          if (!delta) return;
                          e.preventDefault();
                          e.stopPropagation();
                          const step = e.shiftKey ? 0.05 : 0.01;
                          setEdits((prev) => ({
                            ...prev,
                            crop: adjust(
                              prev.crop,
                              handle,
                              delta[0] * step,
                              delta[1] * step,
                            ),
                          }));
                        }}
                      >
                        <span className="size-3 rounded-sm border border-primary bg-white" />
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={cropMode ? "solid" : "flat"}
              aria-pressed={cropMode}
              onPress={() => setCropMode(!cropMode)}
            >
              {cropMode ? "完成裁剪" : "裁剪"}
            </Button>
            <Button size="sm" variant="flat" onPress={rotate}>
              顺时针旋转 90°
            </Button>
            <Button size="sm" variant="light" onPress={restore}>
              恢复原图
            </Button>
          </div>
          {cropMode && (
            <p className="text-xs text-default-500">
              拖动四角调整大小，拖动框内移动位置。也可用方向键调整。
            </p>
          )}
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
            <Checkbox
              isSelected={white}
              onValueChange={(value) => {
                setEdits((prev) => ({ ...prev, white: value }));
                if (original) setBackground("checker");
              }}
            >
              将接近白色转为透明
            </Checkbox>
            {white && (
              <Slider
                size="sm"
                label="去白柔化阈值"
                minValue={5}
                maxValue={100}
                value={threshold}
                onChange={(v) =>
                  setEdits((prev) => ({
                    ...prev,
                    threshold: Array.isArray(v) ? v[0] : v,
                  }))
                }
              />
            )}
            <Slider
              size="sm"
              label="颜色浓度"
              minValue={0}
              maxValue={200}
              value={saturation}
              onChange={(v) =>
                setEdits((prev) => ({
                  ...prev,
                  saturation: Array.isArray(v) ? v[0] : v,
                }))
              }
            />
          </fieldset>
        </>
      )}
    </section>
  );
}

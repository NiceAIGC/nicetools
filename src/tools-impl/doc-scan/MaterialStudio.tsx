import { useEffect, useRef, useState } from "react";
import {
  Button,
  Checkbox,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Tabs,
  Tab,
} from "@heroui/react";
import type { Asset, Graphic, Kind } from "./layers";
import { StudioPen, useStudioPen } from "./StudioPen";
import { StudioUpload, useStudioUpload } from "./StudioUpload";
import {
  canvasOf,
  checker,
  confirmStudioImage,
  encodeTrimmed,
} from "./studio-image";

type StudioKind = Exclude<Kind, "template">;
type Props = {
  kind: StudioKind;
  onClose: () => void;
  onUse: (asset: Asset, save: boolean) => void;
  canSave: boolean;
  initialFile?: File;
  initialAsset?: Asset;
};
type Mode = "draw" | "typed" | "upload" | "preset";
const PRESETS = ["草稿", "已阅", "内部使用", "仅供参考"];
const FONTS = [
  ["楷体", "KaiTi, STKaiti, serif"],
  ["行书风格", "cursive"],
  ["手写风格", "Comic Sans MS, cursive"],
] as const;
const names = {
  signature: "我的签名",
  stamp: "我的印章",
  image: "我的图片水印",
};
const titles = { signature: "添加签名", stamp: "添加印章", image: "图片水印" };

function buildTextGraphic(
  text: string,
  color: string,
  font: string,
  preset: boolean,
) {
  if (!text) return null;
  const canvas = canvasOf(preset ? 440 : 900, preset ? 150 : 240);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  if (preset) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 7;
    ctx.strokeRect(8, 8, 424, 134);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = preset ? "bold 58px sans-serif" : `96px ${font}`;
  ctx.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 40);
  return encodeTrimmed(canvas);
}

export function MaterialStudio({
  kind,
  onClose,
  onUse,
  canSave,
  initialFile: dropped,
  initialAsset,
}: Props) {
  const ink =
    kind === "signature" && initialAsset?.graphic?.strokes?.length
      ? initialAsset.graphic
      : undefined;
  const [initialFile] = useState(() => {
    if (dropped || ink || !initialAsset?.graphic) return dropped;
    const png = initialAsset.graphic.png;
    const bytes = Uint8Array.from(atob(png.slice(png.indexOf(",") + 1)), (c) =>
      c.charCodeAt(0),
    );
    return new File([bytes], `${initialAsset.name}.png`, { type: "image/png" });
  });
  const [mode, setMode] = useState<Mode>(
    kind === "signature" && !initialFile ? "draw" : "upload",
  );
  const [color, setColor] = useState("#111827");
  const [typed, setTyped] = useState("");
  const [font, setFont] = useState<string>(FONTS[0][1]);
  const [name, setName] = useState(initialAsset?.name ?? names[kind]);
  const [save, setSave] = useState(false);
  const [preset, setPreset] = useState(PRESETS[0]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [full, setFull] = useState(false);
  const dialog = useRef<HTMLElement | null>(null);
  const header = useRef<HTMLSpanElement>(null);
  const submission = useRef<AbortController | null>(null);
  const upload = useStudioUpload(initialFile, setError);
  const pen = useStudioPen(color, setError, ink);

  useEffect(() => {
    function onFullscreen() {
      if (dialog.current && document.fullscreenElement !== dialog.current) {
        dialog.current = null;
        setFull(false);
      }
    }
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      if (dialog.current && document.fullscreenElement === dialog.current)
        void document.exitFullscreen().catch(() => {});
      submission.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!initialFile) return;
    setMode("upload");
    setFull(false);
    if (dialog.current && document.fullscreenElement === dialog.current)
      void document.exitFullscreen().catch(() => {});
    dialog.current = null;
  }, [initialFile]);

  function toggleFull() {
    if (full) {
      setFull(false);
      if (dialog.current && document.fullscreenElement === dialog.current)
        void document.exitFullscreen().catch(() => {});
      dialog.current = null;
      return;
    }
    setFull(true);
    // In mobile browsers without fullscreen/orientation support, the writing surface rotates in CSS.
    const element = header.current?.closest<HTMLElement>('[role="dialog"]');
    if (!element?.requestFullscreen || document.fullscreenElement) return;
    dialog.current = element;
    void element.requestFullscreen().then(
      () => {
        if (dialog.current !== element || !element.isConnected) {
          if (document.fullscreenElement === element)
            void document.exitFullscreen().catch(() => {});
          return;
        }
        const orientation = screen.orientation as
          | (ScreenOrientation & {
              lock?: (value: "landscape") => Promise<void>;
            })
          | undefined;
        void orientation?.lock?.("landscape").catch(() => {});
      },
      () => {
        if (dialog.current === element) dialog.current = null;
      },
    );
  }

  async function useMaterial(direct = false) {
    if (submission.current || (mode === "upload" && upload.loading)) return;
    // Go's validation forbids control characters, even when pasted into the name input.
    const materialName = name.trim() || "未命名素材";
    if (
      /[\u0000-\u001f\u007f-\u009f]/u.test(materialName) ||
      [...materialName].length > 80
    ) {
      setError("素材名称须为 1–80 个字符，且不能含控制字符。");
      return;
    }
    const controller = new AbortController();
    submission.current = controller;
    setBusy(true);
    setError("");
    try {
      let graphic: Graphic | null;
      if (mode === "upload") {
        // Paint the busy state before full-resolution processing, then encode asynchronously.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (controller.signal.aborted) return;
        graphic = upload.source
          ? await confirmStudioImage(upload.source, upload.edits, direct)
          : null;
      } else if (mode === "draw") {
        graphic = await pen.graphic();
      } else {
        graphic = await buildTextGraphic(
          mode === "preset" ? preset : typed.trim(),
          mode === "preset" ? "#b91c1c" : color,
          font,
          mode === "preset",
        );
      }
      if (controller.signal.aborted) return;
      if (!graphic) {
        setError(
          mode === "upload"
            ? "当前范围没有可见内容，请调整去白阈值或裁剪范围。"
            : "请先创建素材。",
        );
        return;
      }
      onUse(
        {
          kind,
          name: materialName,
          graphic,
          tags: initialAsset?.tags,
          favorite: initialAsset?.favorite,
          ...(mode === "preset" ? { tags: preset } : {}),
        },
        canSave && save,
      );
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "无法生成素材图片。");
    } finally {
      submission.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const disabled =
    busy ||
    (mode === "upload" && (upload.loading || !upload.source)) ||
    (mode === "draw" && !pen.status.count) ||
    (mode === "typed" && !typed.trim());
  return (
    <Modal
      isOpen
      onClose={onClose}
      size={full ? "full" : "3xl"}
      scrollBehavior="inside"
      isKeyboardDismissDisabled={full}
      isDismissable={!full}
      classNames={{
        base: full
          ? "m-0 h-dvh max-h-dvh w-dvw max-w-none rounded-none"
          : "max-h-[100dvh] sm:max-h-[95dvh]",
        closeButton: "z-10",
      }}
    >
      <ModalContent>
        <ModalHeader
          className={`flex flex-wrap items-center gap-2 pr-12 ${full ? "px-3 py-2" : ""}`}
        >
          <span ref={header}>{titles[kind]}</span>
          {mode === "draw" && (
            <Button
              size="sm"
              variant="flat"
              isDisabled={busy}
              onPress={toggleFull}
            >
              {full ? "退出全屏" : "横向全屏书写"}
            </Button>
          )}
        </ModalHeader>
        <ModalBody className={full ? "min-h-0 gap-2 px-3 py-1" : "gap-4"}>
          {kind === "signature" && !full && (
            <Tabs
              selectedKey={mode}
              isDisabled={busy}
              aria-label="素材制作方式"
              onSelectionChange={(key) => {
                setError("");
                setMode(String(key) as Mode);
              }}
            >
              <Tab key="draw" title="手写绘制" />
              <Tab key="typed" title="文字签名" />
              <Tab key="upload" title="上传图片" />
            </Tabs>
          )}
          {kind === "signature" && (
            <div
              className={
                mode !== "draw"
                  ? "hidden"
                  : full
                    ? "flex min-h-0 flex-1 flex-col"
                    : undefined
              }
            >
              <StudioPen
                pen={pen}
                color={color}
                setColor={setColor}
                full={full}
                busy={busy}
              />
            </div>
          )}
          {mode === "typed" && (
            <section className="grid gap-3">
              <Input
                label="签名文字"
                value={typed}
                onValueChange={setTyped}
                maxLength={32}
              />
              <div
                className="flex flex-wrap gap-2"
                role="group"
                aria-label="签名字体"
              >
                {FONTS.map(([label, value]) => (
                  <Button
                    size="sm"
                    key={value}
                    aria-pressed={font === value}
                    variant={font === value ? "solid" : "flat"}
                    onPress={() => setFont(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm">
                签名颜色
                <input
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                />
              </label>
              <div
                className="break-all rounded-xl border p-5 text-center text-4xl"
                style={{ ...checker, color, fontFamily: font }}
              >
                {typed || "在此预览签名"}
              </div>
            </section>
          )}
          {kind === "stamp" && (
            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="业务印章"
            >
              <span className="text-sm">业务印章</span>
              {PRESETS.map((item) => (
                <Button
                  key={item}
                  size="sm"
                  isDisabled={busy}
                  aria-pressed={mode === "preset" && preset === item}
                  variant={
                    mode === "preset" && preset === item ? "solid" : "flat"
                  }
                  onPress={() => {
                    setError("");
                    setPreset(item);
                    setMode("preset");
                  }}
                >
                  {item}
                </Button>
              ))}
            </div>
          )}
          <div className={mode === "upload" ? undefined : "hidden"}>
            <StudioUpload
              upload={upload}
              onDirect={() => void useMaterial(true)}
              busy={busy}
            />
          </div>
          {mode === "preset" && (
            <div className="grid gap-3">
              <div className="mx-auto border-4 border-danger px-8 py-3 text-3xl font-bold text-danger">
                {preset}
              </div>
              <Button
                variant="flat"
                isDisabled={busy}
                onPress={() => {
                  setMode("upload");
                  setError("");
                }}
              >
                返回图片上传
              </Button>
            </div>
          )}
          {!full && (
            <>
              <Input
                label="素材名称"
                value={name}
                onValueChange={setName}
                maxLength={80}
                isDisabled={busy}
              />
              {canSave && (
                <Checkbox
                  isSelected={save}
                  onValueChange={setSave}
                  isDisabled={busy}
                >
                  保存到我的素材（默认不保存）
                </Checkbox>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </ModalBody>
        <ModalFooter className={full ? "px-3 py-2" : undefined}>
          <Button variant="light" onPress={full ? toggleFull : onClose}>
            {full ? "返回编辑" : "取消"}
          </Button>
          <Button
            color="primary"
            isDisabled={disabled}
            isLoading={busy}
            onPress={() => void useMaterial()}
          >
            使用此素材
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

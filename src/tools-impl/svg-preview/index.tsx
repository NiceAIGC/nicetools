import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
} from "react";
import {
  Accordion,
  AccordionItem,
  addToast,
  Alert,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Chip,
  Code,
  Kbd,
  Select,
  SelectItem,
  Spinner,
  Switch,
  Textarea,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import { ImageIcon } from "../../components/icons";
import { parseSvgSource, type ParsedSvg, type ParseResult } from "./svg";

const EXAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 300" width="480" height="300">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#4f46e5"/>
      <stop offset="1" stop-color="#06b6d4"/>
    </linearGradient>
    <linearGradient id="card" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.96"/>
      <stop offset="1" stop-color="#e0f2fe" stop-opacity="0.92"/>
    </linearGradient>
  </defs>
  <rect width="480" height="300" rx="28" fill="url(#bg)"/>
  <circle cx="390" cy="62" r="56" fill="#ffffff" fill-opacity="0.16"/>
  <circle cx="84" cy="250" r="92" fill="#ffffff" fill-opacity="0.1"/>
  <rect x="36" y="36" width="408" height="228" rx="22" fill="url(#card)"/>
  <g transform="translate(78 98)">
    <rect width="88" height="88" rx="20" fill="#4f46e5"/>
    <path d="M20 58 L38 36 L52 50 L66 30 L78 58 Z" fill="#ffffff"/>
    <circle cx="27" cy="25" r="8" fill="#a5f3fc"/>
  </g>
  <text x="198" y="136" font-family="Arial, sans-serif" font-size="34" font-weight="700" fill="#1e1b4b">SVG Preview</text>
  <text x="198" y="170" font-family="Arial, sans-serif" font-size="16" fill="#475569">Paste · Edit · Download</text>
  <rect x="198" y="194" width="128" height="32" rx="16" fill="#4f46e5"/>
  <text x="262" y="215" text-anchor="middle" font-family="Arial, sans-serif" font-size="13" fill="#ffffff">LOCAL ONLY</text>
</svg>`;

const MAX_SVG_BYTES = 10 * 1024 * 1024;
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 20;
const ZOOM_STEP = 1.25;

type StageBg = "checker" | "white" | "dark";

const STAGE_BACKGROUNDS: Record<StageBg, CSSProperties> = {
  checker: {
    backgroundColor: "#ffffff",
    backgroundImage:
      "linear-gradient(45deg, #e5e7eb 25%, transparent 25%), linear-gradient(-45deg, #e5e7eb 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e7eb 75%), linear-gradient(-45deg, transparent 75%, #e5e7eb 75%)",
    backgroundSize: "20px 20px",
    backgroundPosition: "0 0, 0 10px, 10px -10px, -10px 0px",
  },
  white: { backgroundColor: "#ffffff" },
  dark: { backgroundColor: "#111827" },
};

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

function formatDimension(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

function formatZoom(zoom: number): string {
  const percent = zoom * 100;
  return `${percent >= 10 ? Math.round(percent) : Number(percent.toFixed(1))}%`;
}

function outputFileName(fileName: string): string {
  const base = fileName
    .replace(/\.svg$/i, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .trim();
  return `${base || "svg-preview"}.svg`;
}

type PreviewState = {
  source: string;
  result: ParseResult;
};

type ImageDimensions = { width: number; height: number };

export default function SvgPreview() {
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState("");
  const [imageDims, setImageDims] = useState<ImageDimensions | null>(null);
  const [zoom, setZoom] = useState(1);
  const [stageBg, setStageBg] = useState<StageBg>("checker");
  const [showBorder, setShowBorder] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [panning, setPanning] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const previewResult = preview?.result;
  const parsed: ParsedSvg | null = previewResult?.ok ? previewResult.svg : null;
  const currentResult = preview && preview.source === source ? preview.result : null;
  const parseError = currentResult && !currentResult.ok ? currentResult.error : "";
  const pending = preview?.source !== source && source.trim().length > 0;
  const statusLabel = !source.trim()
    ? "等待输入"
    : pending
      ? "解析中…"
      : parsed
        ? "已预览"
        : "代码有误";
  const statusColor: "default" | "success" | "danger" =
    !source.trim() || pending ? "default" : parsed ? "success" : "danger";

  const normalizedSource = parsed?.source ?? "";
  const displayDims: ImageDimensions | null = parsed
    ? imageDims ?? {
        width: parsed.width ?? 300,
        height: parsed.height ?? 150,
      }
    : null;

  function previewNow(value: string = source) {
    setPreview({ source: value, result: parseSvgSource(value) });
  }

  // 停止输入后短暂延迟再解析，避免大段 SVG 在每个按键上同步解析。
  useEffect(() => {
    if (!source.trim()) {
      setPreview((previous) =>
        previous?.source === source
          ? previous
          : { source, result: parseSvgSource("") },
      );
      return;
    }
    const timer = window.setTimeout(() => {
      setPreview((previous) =>
        previous?.source === source
          ? previous
          : { source, result: parseSvgSource(source) },
      );
    }, 220);
    return () => window.clearTimeout(timer);
  }, [source]);

  useEffect(() => {
    if (!normalizedSource) {
      setPreviewUrl("");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([normalizedSource], { type: "image/svg+xml;charset=utf-8" }),
    );
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [normalizedSource]);

  useEffect(() => {
    const stage = stageRef.current;
    if (stage) {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    }
    dragRef.current = null;
    setPanning(false);
    setImageLoaded(false);
    setImageError("");
    setImageDims(null);
  }, [previewUrl]);

  const fitToStage = useCallback((width: number, height: number) => {
    const stage = stageRef.current;
    if (!stage || width <= 0 || height <= 0) return;
    const availableWidth = Math.max(stage.clientWidth - 80, 80);
    const availableHeight = Math.max(stage.clientHeight - 80, 80);
    const nextZoom = clampZoom(
      Math.min(availableWidth / width, availableHeight / height, 4),
    );
    setZoom(nextZoom);
    requestAnimationFrame(() => {
      if (stageRef.current) {
        stageRef.current.scrollLeft = 0;
        stageRef.current.scrollTop = 0;
      }
    });
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    function onWheel(event: WheelEvent) {
      if (!(event.ctrlKey || event.metaKey) || !previewUrl) return;
      event.preventDefault();
      setZoom((previous) =>
        clampZoom(previous * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP)),
      );
    }
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [previewUrl]);

  function handleImageLoad(event: SyntheticEvent<HTMLImageElement>) {
    if (!parsed) return;
    const image = event.currentTarget;
    const width =
      parsed.width ?? (image.naturalWidth > 0 ? image.naturalWidth : 300);
    const height =
      parsed.height ?? (image.naturalHeight > 0 ? image.naturalHeight : 150);
    setImageDims({ width, height });
    setImageLoaded(true);
    setImageError("");
    fitToStage(width, height);
  }

  function handleImageError() {
    setImageLoaded(false);
    setImageError("浏览器无法渲染该 SVG，请检查是否包含受限标签或无法访问的外部资源。");
  }

  function fitPreview() {
    if (displayDims) fitToStage(displayDims.width, displayDims.height);
  }

  function zoomBy(factor: number) {
    setZoom((previous) => clampZoom(previous * factor));
  }

  function resetZoom() {
    setZoom(1);
    const stage = stageRef.current;
    if (stage) {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType !== "mouse" || event.button !== 0 || !imageLoaded) return;
    const stage = stageRef.current;
    if (!stage) return;
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: stage.scrollLeft,
      top: stage.scrollTop,
    };
    stage.setPointerCapture(event.pointerId);
    setPanning(true);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    stage.scrollLeft = drag.left - (event.clientX - drag.x);
    stage.scrollTop = drag.top - (event.clientY - drag.y);
  }

  function endPan(event: ReactPointerEvent<HTMLDivElement>) {
    const stage = stageRef.current;
    if (stage && stage.hasPointerCapture(event.pointerId)) {
      stage.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setPanning(false);
  }

  async function loadFile(file: File) {
    const isSvgFile =
      /\.svg$/i.test(file.name) || file.type === "image/svg+xml";
    if (!isSvgFile) {
      addToast({ title: "请选择 .svg 文件", color: "danger" });
      return;
    }
    if (file.size > MAX_SVG_BYTES) {
      addToast({ title: "SVG 文件不能超过 10 MiB", color: "danger" });
      return;
    }
    try {
      const text = await file.text();
      setSource(text);
      setFileName(file.name);
      previewNow(text);
    } catch {
      addToast({ title: "读取文件失败，请重试", color: "danger" });
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void loadFile(file);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragging(false);
  }

  function clearAll() {
    setSource("");
    setFileName("");
    setPreview(null);
    setPreviewUrl("");
    setImageLoaded(false);
    setImageError("");
    setImageDims(null);
    setZoom(1);
    setPanning(false);
    dragRef.current = null;
  }

  function loadExample() {
    setFileName("");
    setSource(EXAMPLE_SVG);
    previewNow(EXAMPLE_SVG);
  }

  async function copySource() {
    const copied = await copyText(source);
    addToast({
      title: copied ? "SVG 代码已复制" : "复制失败，请手动选择文本",
      color: copied ? "success" : "danger",
    });
  }

  function downloadSvg() {
    const result = parseSvgSource(source);
    setPreview({ source, result });
    if (!result.ok) {
      addToast({
        title: result.error || "请先输入 SVG 代码",
        color: "danger",
      });
      return;
    }
    const blob = new Blob([result.svg.source], {
      type: "image/svg+xml;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = outputFileName(fileName);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    addToast({ title: "已开始下载 SVG 文件", color: "success" });
  }

  const imageLoadedForStage = imageLoaded && !!previewUrl && !imageError;

  return (
    <div
      className="relative flex min-w-0 flex-col gap-4"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".svg,image/svg+xml"
        className="hidden"
        aria-label="选择 SVG 文件"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void loadFile(file);
        }}
      />

      <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]">
        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold text-foreground">SVG 源码</p>
              <p className="mt-1 text-xs text-default-500">
                粘贴代码、输入或拖入 .svg 文件；停止输入后自动预览，全部在浏览器本地处理
              </p>
            </div>
            <Chip
              size="sm"
              variant="flat"
              color={statusColor}
              aria-live="polite"
            >
              {statusLabel}
            </Chip>
          </CardHeader>
          <CardBody className="gap-3">
            <Textarea
              aria-label="SVG 代码"
              label="SVG 代码"
              labelPlacement="outside"
              placeholder="在此粘贴 SVG 代码，例如 <svg xmlns=&quot;http://www.w3.org/2000/svg&quot; ...>...</svg>"
              value={source}
              onValueChange={setSource}
              spellCheck="false"
              minRows={18}
              maxRows={30}
              variant="bordered"
              classNames={{ input: "font-mono text-xs leading-5" }}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                  event.preventDefault();
                  previewNow();
                }
              }}
            />
            {fileName ? (
              <p className="truncate text-xs text-default-500" title={fileName}>
                当前文件：{fileName}
              </p>
            ) : null}
            {parseError ? (
              <Alert
                color="danger"
                variant="flat"
                title="无法预览"
                description={parseError}
              />
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                color="primary"
                onPress={() => previewNow()}
              >
                预览 SVG
              </Button>
              <Button
                size="sm"
                variant="flat"
                onPress={() => fileInputRef.current?.click()}
              >
                上传 SVG
              </Button>
              <Button size="sm" variant="flat" onPress={loadExample}>
                查看示例
              </Button>
              <Button
                size="sm"
                variant="light"
                color="danger"
                isDisabled={!source && !fileName}
                onPress={clearAll}
              >
                清空
              </Button>
              <span className="ml-auto hidden items-center gap-1 text-xs text-default-400 sm:inline-flex">
                <Kbd keys={["ctrl"]}>Enter</Kbd>
                <span>立即预览</span>
              </span>
            </div>
          </CardBody>
        </Card>

        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-col gap-3">
            <div className="flex w-full flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-foreground">预览画布</p>
                <p className="mt-1 text-xs text-default-500">
                  拖拽平移，Ctrl/⌘ + 滚轮缩放；红色边界只用于预览
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="flat"
                  isIconOnly
                  aria-label="缩小"
                  isDisabled={!imageLoadedForStage}
                  onPress={() => zoomBy(1 / ZOOM_STEP)}
                >
                  −
                </Button>
                <Chip size="sm" variant="flat" aria-label="当前缩放比例">
                  {formatZoom(zoom)}
                </Chip>
                <Button
                  size="sm"
                  variant="flat"
                  isIconOnly
                  aria-label="放大"
                  isDisabled={!imageLoadedForStage}
                  onPress={() => zoomBy(ZOOM_STEP)}
                >
                  +
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={!imageLoadedForStage}
                  onPress={resetZoom}
                >
                  100%
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={!imageLoadedForStage}
                  onPress={fitPreview}
                >
                  适应窗口
                </Button>
              </div>
            </div>
            <div className="flex w-full flex-wrap items-center gap-3">
              <Switch
                size="sm"
                isSelected={showBorder}
                onValueChange={setShowBorder}
              >
                红色边界
              </Switch>
              <Select
                aria-label="预览背景"
                size="sm"
                className="w-32"
                disallowEmptySelection
                selectedKeys={[stageBg]}
                onChange={(event) => setStageBg(event.target.value as StageBg)}
              >
                <SelectItem key="checker">透明棋盘格</SelectItem>
                <SelectItem key="white">白色</SelectItem>
                <SelectItem key="dark">深色</SelectItem>
              </Select>
            </div>
          </CardHeader>
          <CardBody className="gap-3">
            <div
              ref={stageRef}
              role="region"
              aria-label="SVG 预览区域"
              className={`relative h-[460px] min-w-0 select-none overflow-auto rounded-large border border-default-200 sm:h-[560px] xl:h-[650px] ${
                imageLoadedForStage
                  ? panning
                    ? "cursor-grabbing"
                    : "cursor-grab"
                  : ""
              }`}
              style={STAGE_BACKGROUNDS[stageBg]}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endPan}
              onPointerCancel={endPan}
              onLostPointerCapture={endPan}
            >
              {imageError ? (
                <div className="flex h-full items-center justify-center p-6">
                  <Alert
                    color="danger"
                    variant="flat"
                    title="SVG 渲染失败"
                    description={imageError}
                    className="max-w-md"
                  />
                </div>
              ) : previewUrl && parsed && displayDims ? (
                <>
                  <div className="flex min-h-full w-max min-w-full items-center justify-center p-8">
                    <div
                      className="relative shrink-0"
                      style={{
                        width: displayDims.width * zoom,
                        height: displayDims.height * zoom,
                        outline: showBorder
                          ? "1px solid #ef4444"
                          : "1px solid transparent",
                      }}
                    >
                      <img
                        src={previewUrl}
                        alt="SVG 预览图"
                        draggable={false}
                        className="block h-full w-full select-none"
                        style={{ opacity: imageLoaded ? 1 : 0 }}
                        onLoad={handleImageLoad}
                        onError={handleImageError}
                      />
                    </div>
                  </div>
                  {!imageLoaded ? (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                      <Spinner label="正在渲染…" />
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-default-500">
                  <span aria-hidden="true" className="text-default-300 dark:text-default-600">
                    <ImageIcon size={42} />
                  </span>
                  <p>
                    {source.trim() && parseError
                      ? "请先修正左侧 SVG 代码"
                      : "在左侧粘贴 SVG 代码或拖入 .svg 文件"}
                  </p>
                  <p className="text-xs text-default-400">
                    解析成功后会自动显示预览
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {parsed && displayDims ? (
                <>
                  <Chip size="sm" variant="flat">
                    尺寸 {formatDimension(displayDims.width)} ×{" "}
                    {formatDimension(displayDims.height)}
                  </Chip>
                  <Chip size="sm" variant="flat">
                    元素 {parsed.elements}
                  </Chip>
                  <Chip size="sm" variant="flat">
                    {formatBytes(parsed.bytes)}
                  </Chip>
                  {parsed.viewBox ? (
                    <Chip size="sm" variant="flat" className="max-w-full">
                      viewBox {parsed.viewBox}
                    </Chip>
                  ) : null}
                  {parsed.scripts > 0 ? (
                    <Chip size="sm" color="warning" variant="flat">
                      检测到脚本（预览不执行）
                    </Chip>
                  ) : null}
                </>
              ) : (
                <span className="text-default-400">
                  解析后显示尺寸、元素数量与文件大小。
                </span>
              )}
            </div>
          </CardBody>
          <CardFooter className="flex flex-wrap items-center justify-between gap-3 border-t border-default-100 px-6 py-3">
            <Button
              size="sm"
              variant="flat"
              isDisabled={!source.trim()}
              onPress={() => void copySource()}
            >
              复制代码
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-default-400">
                下载内容不包含红色边界
              </span>
              <Button
                size="sm"
                color="primary"
                isDisabled={!source.trim()}
                onPress={downloadSvg}
              >
                下载 SVG
              </Button>
            </div>
          </CardFooter>
        </Card>
      </div>

      <Accordion variant="bordered">
        <AccordionItem
          key="guide"
          aria-label="使用说明与安全边界"
          title="使用说明与安全边界"
          subtitle="本地解析、隔离渲染与导出"
        >
          <div className="flex flex-col gap-3 pb-2 text-sm text-default-600">
            <Alert color="primary" variant="flat" title="全部在浏览器本地处理">
              SVG 代码和文件不会上传到服务器；修改代码后自动更新预览，也可按
              Ctrl/⌘ + Enter 立即解析。
            </Alert>
            <div className="grid gap-2 sm:grid-cols-2">
              <Code className="whitespace-normal">
                缩放：工具栏 − / + 或 Ctrl/⌘ + 滚轮
              </Code>
              <Code className="whitespace-normal">
                平移：放大后在预览区按住鼠标拖动
              </Code>
              <Code className="whitespace-normal">
                背景：棋盘格 / 白色 / 深色，便于检查透明度
              </Code>
              <Code className="whitespace-normal">
                导出：下载 SVG 不包含预览用红色边界
              </Code>
            </div>
            <p>
              预览以图片隔离模式渲染，SVG 中的脚本不会执行；外部字体、图片等资源可能不会加载。下载的是当前 SVG
              源码。
            </p>
          </div>
        </AccordionItem>
      </Accordion>

      {dragging ? (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-large border-2 border-dashed border-primary bg-primary-50/90 text-base font-medium text-primary dark:bg-primary-50/10">
          松开以载入 SVG 文件
        </div>
      ) : null}
    </div>
  );
}

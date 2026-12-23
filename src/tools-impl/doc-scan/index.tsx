import { useEffect, useMemo, useRef, useState } from "react";
import {
  Accordion,
  AccordionItem,
  addToast,
  Button,
  Card,
  CardBody,
  CardHeader,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Progress,
  Select,
  SelectItem,
  Slider,
  Switch,
} from "@heroui/react";
import {
  buildPdf,
  computePageGeometry,
  loadSavedSettings,
  PAPER_OPTIONS,
  saveSettings,
  SCAN_PRESETS,
  type OutputFormat,
  type OutputSettings,
  type PaperKey,
  type PdfPageSpec,
  type ScanSettings,
} from "./scan";
import { renderPreviewCanvas } from "./paint";
import { renderAllPages } from "./render-pool";
import { loadDocument, SUPPORTED_INPUT_LABEL, type LoadedDocument } from "./readers";

const PRESET_LABELS: Record<string, string> = {
  soft: "轻度扫描",
  standard: "标准扫描",
  vintage: "复古泛黄",
  copy: "黑白复印",
  custom: "自定义",
};

const MODE_LABELS: Record<string, string> = {
  color: "彩色",
  gray: "灰度",
  bw: "黑白",
};

const FORMAT_OPTIONS: Array<{ key: OutputFormat; label: string }> = [
  { key: "pdf", label: "PDF 文档" },
  { key: "png-zip", label: "PNG 图片包（ZIP）" },
  { key: "jpeg-zip", label: "JPEG 图片包（ZIP）" },
];

const ACCEPT_TYPES = ".pdf,image/*,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.log,.text";
const ZOOM_STEP = 1.25;
const ZOOM_MIN = 25;
const ZOOM_MAX = 400;
const PREVIEW_DPI = 96;
const PREVIEW_DEBOUNCE_MS = 150;

function sliderValue(value: number | number[]): number {
  return Array.isArray(value) ? value[0] : value;
}

/** 输出文件主名：首文件名（多文件时“合并文档”）+ 用户后缀；后缀留空沿用原名。 */
function outputBaseName(documents: LoadedDocument[], suffix: string): string {
  const trimmed = suffix.trim();
  const stem =
    documents.length > 1
      ? "合并文档"
      : (documents[0]?.name ?? "文档").replace(/\.[^.]+$/, "");
  return trimmed ? `${stem}${trimmed}` : stem;
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function DocScan() {
  const [saved] = useState(loadSavedSettings);
  const [documents, setDocuments] = useState<LoadedDocument[]>([]);
  const [settings, setSettings] = useState<ScanSettings>(saved.settings);
  const [presetKey, setPresetKey] = useState(saved.presetKey);
  const [output, setOutput] = useState<OutputSettings>(saved.output);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [zoomCanvas, setZoomCanvas] = useState<HTMLCanvasElement | null>(null);
  const originalRef = useRef<HTMLCanvasElement>(null);
  const scannedRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const pages = useMemo(() => documents.flatMap((doc) => doc.pages), [documents]);
  const hasText = useMemo(
    () => pages.some((page) => (page.textItems?.length ?? 0) > 0),
    [pages],
  );
  const isPdfFormat = output.format === "pdf";

  useEffect(() => {
    saveSettings({ settings, presetKey, output });
  }, [settings, presetKey, output]);

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, Math.max(0, pages.length - 1)));
  }, [pages.length]);

  // 原文与扫描效果并排预览：同一页、同一份渲染代码，保证所见即所得。
  useEffect(() => {
    const page = pages[currentPage];
    const original = originalRef.current;
    const scanned = scannedRef.current;
    if (!page || !original || !scanned) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const originalWidth = Math.min(
            820,
            Math.max(320, Math.round((page.widthPt * PREVIEW_DPI) / 72)),
          );
          const [source, rendered] = await Promise.all([
            page.render(originalWidth),
            renderPreviewCanvas(page, settings, currentPage, PREVIEW_DPI),
          ]);
          if (cancelled) return;
          original.width = source.width;
          original.height = source.height;
          original.getContext("2d")?.drawImage(source, 0, 0);
          scanned.width = rendered.width;
          scanned.height = rendered.height;
          scanned.getContext("2d")?.drawImage(rendered, 0, 0);
        } catch {
          // 预览失败不打断界面；生成时同一错误会以 Toast 报出。
        }
      })();
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pages, settings, currentPage]);

  // 放大查看：按输出 DPI 渲染当前页。
  useEffect(() => {
    const page = pages[currentPage];
    if (!zoomOpen || !zoomCanvas || !page) return;
    let cancelled = false;
    const dpi = Math.min(300, Math.max(150, settings.dpi));
    void renderPreviewCanvas(page, settings, currentPage, dpi).then((rendered) => {
      if (cancelled) return;
      zoomCanvas.width = rendered.width;
      zoomCanvas.height = rendered.height;
      zoomCanvas.getContext("2d")?.drawImage(rendered, 0, 0);
    });
    return () => {
      cancelled = true;
    };
  }, [zoomOpen, zoomCanvas, pages, settings, currentPage]);

  function update(patch: Partial<ScanSettings>) {
    setSettings((previous) => ({ ...previous, ...patch }));
    setPresetKey("custom");
  }

  function updateOutput(patch: Partial<OutputSettings>) {
    setOutput((previous) => ({ ...previous, ...patch }));
  }

  async function addFiles(files: File[]) {
    for (const file of files) {
      try {
        const loaded = await loadDocument(file);
        setDocuments((previous) => [...previous, loaded]);
      } catch (error) {
        addToast({
          title: `无法读取 ${file.name}`,
          description: error instanceof Error ? error.message : String(error),
          color: "danger",
        });
      }
    }
  }

  function removeDocument(index: number) {
    documents[index]?.dispose?.();
    setDocuments((previous) => previous.filter((_, position) => position !== index));
  }

  function clearDocuments() {
    documents.forEach((doc) => doc.dispose?.());
    setDocuments([]);
    setProgress(0);
  }

  async function generate() {
    if (pages.length === 0 || busy) return;
    setBusy(true);
    setProgress(0);
    try {
      const base = outputBaseName(documents, output.suffix);
      if (output.format === "pdf") {
        const outputs = await renderAllPages(
          pages,
          settings,
          "image/jpeg",
          0.82,
          ({ done, total }) => setProgress(Math.round((done / total) * 100)),
        );
        const specs: PdfPageSpec[] = outputs.map((result, index) => {
          const geometry = computePageGeometry(pages[index], settings, index);
          const text =
            output.keepText && geometry.textMatrix && pages[index].textItems
              ? pages[index].textItems!.map((item) => ({
                  str: item.str,
                  matrix: geometry.textMatrix!(item),
                }))
              : undefined;
          return {
            jpeg: result.bytes,
            pixelWidth: result.widthPx,
            pixelHeight: result.heightPx,
            pageWidthPt: result.widthPt,
            pageHeightPt: result.heightPt,
            text: text && text.length > 0 ? text : undefined,
          };
        });
        downloadBlob(
          new Blob([buildPdf(specs, output.meta)], { type: "application/pdf" }),
          `${base}.pdf`,
        );
        addToast({ title: `已生成 ${specs.length} 页扫描 PDF`, color: "success" });
      } else {
        const isPng = output.format === "png-zip";
        const outputs = await renderAllPages(
          pages,
          settings,
          isPng ? "image/png" : "image/jpeg",
          0.9,
          ({ done, total }) => setProgress(Math.round((done / total) * 100)),
        );
        // jszip 仅图片包输出需要，动态导入以缩小首屏包体。
        const { default: JSZip } = await import("jszip");
        const zip = new JSZip();
        const extension = isPng ? "png" : "jpg";
        outputs.forEach((result, index) => {
          zip.file(`${base}-${String(index + 1).padStart(2, "0")}.${extension}`, result.bytes);
        });
        const blob = await zip.generateAsync({ type: "blob" });
        downloadBlob(blob, `${base}.zip`);
        addToast({ title: `已导出 ${outputs.length} 张扫描图片`, color: "success" });
      }
    } catch (error) {
      addToast({
        title: "生成扫描件失败",
        description: error instanceof Error ? error.message : String(error),
        color: "danger",
      });
    } finally {
      setBusy(false);
      setProgress(0);
    }
  }

  const generateLabel = isPdfFormat
    ? `生成扫描 PDF（${pages.length} 页）`
    : `导出扫描图片包（${pages.length} 张）`;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card
        shadow="sm"
        className={`border-2 border-dashed transition-colors ${
          dragging ? "border-primary bg-primary-50/40" : "border-default-300 bg-default-50"
        }`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          void addFiles(Array.from(event.dataTransfer.files));
        }}
      >
        <CardBody className="flex-row items-center gap-3 py-3">
          <span className="shrink-0 text-xl" aria-hidden>📠</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-foreground">
              把文档拖进来，或点击“选择文件”
            </p>
            <p
              className="truncate text-xs text-default-500"
              title={`支持 ${SUPPORTED_INPUT_LABEL}；全部在浏览器本地处理，文件不会上传`}
            >
              支持 {SUPPORTED_INPUT_LABEL} · 本地处理不上传
            </p>
          </div>
          <Button
            size="sm"
            color="primary"
            variant="flat"
            className="shrink-0"
            onPress={() => inputRef.current?.click()}
          >
            选择文件
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT_TYPES}
            multiple
            className="hidden"
            aria-label="选择待转换文档"
            onChange={(event) => {
              void addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
        </CardBody>
      </Card>

      {documents.length > 0 && (
        <Card shadow="sm" className="border border-default-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-foreground">待转换文档</p>
              <p className="text-xs text-default-500">
                {documents.length} 个文件 · 共 {pages.length} 页，按添加顺序合并输出
              </p>
            </div>
            <Button size="sm" variant="light" color="danger" onPress={clearDocuments}>
              清空列表
            </Button>
          </CardHeader>
          <CardBody className="gap-2">
            {documents.map((doc, index) => (
              <div
                key={`${doc.name}-${index}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-medium bg-default-50 px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Chip size="sm" variant="flat">{doc.pages.length} 页</Chip>
                  <p className="truncate text-sm text-default-700" title={doc.name}>
                    {doc.name}
                  </p>
                </div>
                <Button size="sm" variant="light" color="danger" onPress={() => removeDocument(index)}>
                  移除
                </Button>
              </div>
            ))}
          </CardBody>
        </Card>
      )}

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader>
            <div>
              <p className="font-semibold text-foreground">扫描效果</p>
              <p className="text-xs text-default-500">套用旋转、噪点、泛黄等真实扫描质感</p>
            </div>
          </CardHeader>
          <CardBody className="gap-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Select
                label="预设"
                selectedKeys={[presetKey]}
                disallowEmptySelection
                onSelectionChange={(keys) => {
                  const next = Array.from(keys)[0] as string;
                  const preset = SCAN_PRESETS[next];
                  if (!preset) return;
                  setSettings(preset);
                  setPresetKey(next);
                }}
              >
                {Object.entries(PRESET_LABELS).map(([key, label]) => (
                  <SelectItem key={key}>{label}</SelectItem>
                ))}
              </Select>
              <Select
                label="色彩"
                selectedKeys={[settings.mode]}
                disallowEmptySelection
                onSelectionChange={(keys) =>
                  update({ mode: Array.from(keys)[0] as ScanSettings["mode"] })
                }
              >
                {Object.entries(MODE_LABELS).map(([key, label]) => (
                  <SelectItem key={key}>{label}</SelectItem>
                ))}
              </Select>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Select
                label="纸张"
                selectedKeys={[settings.paper]}
                disallowEmptySelection
                description="真实扫描仪总是输出统一纸型"
                onSelectionChange={(keys) =>
                  update({ paper: Array.from(keys)[0] as PaperKey })
                }
              >
                {PAPER_OPTIONS.map((option) => (
                  <SelectItem key={option.key}>{option.label}</SelectItem>
                ))}
              </Select>
              <Select
                label="输出格式"
                selectedKeys={[output.format]}
                disallowEmptySelection
                onSelectionChange={(keys) =>
                  updateOutput({ format: Array.from(keys)[0] as OutputFormat })
                }
              >
                {FORMAT_OPTIONS.map((option) => (
                  <SelectItem key={option.key}>{option.label}</SelectItem>
                ))}
              </Select>
            </div>

            <Slider
              label={`输出清晰度 ${settings.dpi} DPI`}
              minValue={72}
              maxValue={300}
              step={6}
              showTooltip
              value={settings.dpi}
              onChange={(value) => update({ dpi: sliderValue(value) })}
            />

            <Switch isSelected={settings.border} onValueChange={(value) => update({ border: value })}>
              添加扫描边框
            </Switch>

            <Accordion variant="bordered" selectionMode="single">
              <AccordionItem key="tune" aria-label="精细调节" title="精细调节">
                <div className="flex flex-col gap-5 pb-2">
                  <Slider
                    label={`旋转角度 ${settings.rotate.toFixed(1)}°`}
                    minValue={0}
                    maxValue={3}
                    step={0.1}
                    showTooltip
                    value={settings.rotate}
                    onChange={(value) => update({ rotate: sliderValue(value) })}
                  />
                  <Slider
                    label={`旋转随机 ${settings.rotateVariance.toFixed(1)}°`}
                    minValue={0}
                    maxValue={1}
                    step={0.1}
                    showTooltip
                    value={settings.rotateVariance}
                    onChange={(value) => update({ rotateVariance: sliderValue(value) })}
                  />
                  <Slider
                    label={`亮度 ${Math.round(settings.brightness * 100)}%`}
                    minValue={0.8}
                    maxValue={1.25}
                    step={0.01}
                    showTooltip
                    value={settings.brightness}
                    onChange={(value) => update({ brightness: sliderValue(value) })}
                  />
                  <Slider
                    label={`对比度 ${Math.round(settings.contrast * 100)}%`}
                    minValue={0.8}
                    maxValue={1.6}
                    step={0.01}
                    showTooltip
                    value={settings.contrast}
                    onChange={(value) => update({ contrast: sliderValue(value) })}
                  />
                  <Slider
                    label={`泛黄 ${Math.round(settings.yellowish * 100)}%`}
                    minValue={0}
                    maxValue={0.5}
                    step={0.01}
                    showTooltip
                    value={settings.yellowish}
                    onChange={(value) => update({ yellowish: sliderValue(value) })}
                  />
                  <Slider
                    label={`模糊 ${settings.blur.toFixed(2)}`}
                    minValue={0}
                    maxValue={1.5}
                    step={0.05}
                    showTooltip
                    value={settings.blur}
                    onChange={(value) => update({ blur: sliderValue(value) })}
                  />
                  <Slider
                    label={`噪点 ${Math.round(settings.noise * 100)}%`}
                    minValue={0}
                    maxValue={0.5}
                    step={0.01}
                    showTooltip
                    value={settings.noise}
                    onChange={(value) => update({ noise: sliderValue(value) })}
                  />
                </div>
              </AccordionItem>

              <AccordionItem key="export" aria-label="导出选项" title="导出选项">
                <div className="flex flex-col gap-5 pb-2">
                  <Input
                    size="sm"
                    label="文件名后缀"
                    labelPlacement="outside"
                    placeholder="追加到原文件名末尾，留空沿用原名"
                    value={output.suffix}
                    onValueChange={(value) => updateOutput({ suffix: value })}
                  />
                  {isPdfFormat && (
                    <>
                      <div className="flex flex-col gap-1">
                        <Switch
                          isSelected={output.keepText}
                          onValueChange={(value) => updateOutput({ keepText: value })}
                          isDisabled={!hasText}
                        >
                          保留文字层
                        </Switch>
                        <p className="text-xs text-default-500">
                          {hasText
                            ? "把原文字层叠回输出 PDF，生成后仍可搜索、复制"
                            : "当前文档没有可保留的文字层（图片输入）"}
                        </p>
                      </div>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Input
                          size="sm"
                          label="标题"
                          labelPlacement="outside"
                          placeholder="PDF 元数据 · 标题"
                          value={output.meta.title}
                          onValueChange={(value) =>
                            updateOutput({ meta: { ...output.meta, title: value } })
                          }
                        />
                        <Input
                          size="sm"
                          label="作者"
                          labelPlacement="outside"
                          placeholder="PDF 元数据 · 作者"
                          value={output.meta.author}
                          onValueChange={(value) =>
                            updateOutput({ meta: { ...output.meta, author: value } })
                          }
                        />
                        <Input
                          size="sm"
                          label="主题"
                          labelPlacement="outside"
                          placeholder="PDF 元数据 · 主题"
                          value={output.meta.subject}
                          onValueChange={(value) =>
                            updateOutput({ meta: { ...output.meta, subject: value } })
                          }
                        />
                        <Input
                          size="sm"
                          label="关键词"
                          labelPlacement="outside"
                          placeholder="PDF 元数据 · 关键词"
                          value={output.meta.keywords}
                          onValueChange={(value) =>
                            updateOutput({ meta: { ...output.meta, keywords: value } })
                          }
                        />
                      </div>
                    </>
                  )}
                </div>
              </AccordionItem>
            </Accordion>

            {busy && <Progress size="sm" color="primary" value={progress} showValueLabel />}
            <Button
              color="primary"
              isLoading={busy}
              isDisabled={pages.length === 0}
              onPress={() => void generate()}
            >
              {generateLabel}
            </Button>
          </CardBody>
        </Card>

        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-foreground">效果预览</p>
              <p className="text-xs text-default-500">原文与扫描效果并排对比，点击扫描图可放大</p>
            </div>
            {pages.length > 0 && (
              <div className="flex items-center gap-1">
                <Button
                  isIconOnly
                  size="sm"
                  variant="flat"
                  aria-label="上一页"
                  isDisabled={currentPage === 0}
                  onPress={() => setCurrentPage((page) => Math.max(0, page - 1))}
                >
                  ←
                </Button>
                <Chip size="sm" color="primary" variant="flat">
                  第 {currentPage + 1} / {pages.length} 页
                </Chip>
                <Button
                  isIconOnly
                  size="sm"
                  variant="flat"
                  aria-label="下一页"
                  isDisabled={currentPage >= pages.length - 1}
                  onPress={() => setCurrentPage((page) => Math.min(pages.length - 1, page + 1))}
                >
                  →
                </Button>
              </div>
            )}
          </CardHeader>
          <CardBody>
            {pages.length === 0 ? (
              <div className="flex min-h-[320px] flex-col items-center justify-center gap-2 rounded-medium border border-dashed border-default-300 text-default-500">
                <span className="text-3xl" aria-hidden>📄</span>
                <p className="text-sm">添加文档后这里会并排显示原文与扫描效果</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <p className="text-center text-xs font-medium text-default-500">原文</p>
                  <div className="flex min-h-[220px] items-center justify-center rounded-medium bg-default-100 p-3">
                    <canvas
                      ref={originalRef}
                      aria-label="原文预览"
                      className="max-h-[360px] w-auto max-w-full rounded-small shadow-medium"
                    />
                  </div>
                </div>
                <div className="flex min-w-0 flex-col gap-2">
                  <p className="text-center text-xs font-medium text-default-500">扫描效果</p>
                  <button
                    type="button"
                    aria-label="放大扫描效果预览"
                    className="group flex min-h-[220px] items-center justify-center rounded-medium bg-default-100 p-3"
                    onClick={() => {
                      setZoom(100);
                      setZoomOpen(true);
                    }}
                  >
                    <canvas
                      ref={scannedRef}
                      aria-hidden="true"
                      className="max-h-[360px] w-auto max-w-full rounded-small shadow-medium transition-opacity group-hover:opacity-90"
                    />
                  </button>
                </div>
              </div>
            )}
          </CardBody>
        </Card>
      </div>

      <Modal isOpen={zoomOpen} onOpenChange={setZoomOpen} size="5xl" scrollBehavior="inside">
        <ModalContent>
          {(onClose) => (
            <>
              <ModalHeader className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  扫描效果预览
                  {pages.length > 0 ? ` · 第 ${currentPage + 1} / ${pages.length} 页` : ""}
                </span>
                <Chip size="sm" variant="flat">{zoom}%</Chip>
              </ModalHeader>
              <ModalBody className="overflow-auto bg-default-100 p-4">
                <div className="w-full overflow-auto">
                  <canvas
                    ref={setZoomCanvas}
                    aria-label="放大后的扫描效果预览"
                    className="mx-auto block h-auto shadow-medium"
                    style={{ width: `${zoom}%`, maxWidth: "none" }}
                  />
                </div>
              </ModalBody>
              <ModalFooter>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={zoom <= ZOOM_MIN}
                  onPress={() => setZoom((value) => Math.max(ZOOM_MIN, Math.round(value / ZOOM_STEP)))}
                >
                  缩小
                </Button>
                <Button size="sm" variant="flat" onPress={() => setZoom(100)}>适应宽度</Button>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={zoom >= ZOOM_MAX}
                  onPress={() => setZoom((value) => Math.min(ZOOM_MAX, Math.round(value * ZOOM_STEP)))}
                >
                  放大
                </Button>
                <Button size="sm" color="primary" onPress={onClose}>完成</Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </div>
  );
}

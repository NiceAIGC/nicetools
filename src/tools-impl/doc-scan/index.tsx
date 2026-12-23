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
  Progress,
  Select,
  SelectItem,
  Slider,
  Switch,
} from "@heroui/react";
import {
  computePageGeometry,
  loadSavedSettings,
  PAPER_OPTIONS,
  saveSettings,
  SCAN_PRESETS,
  type OutputFormat,
  type OutputSettings,
  type PaperKey,
  type ScanSettings,
} from "./scan";
import { useAuth } from "../../auth/AuthContext";
import { useEditor } from "./useEditor";
import { Preview } from "./Preview";
import { Properties } from "./Properties";
import { Library } from "./Library";
import { MaterialStudio } from "./MaterialStudio";
import { pageList, type Layer } from "./layers";
import { exportDocument, outputBaseName } from "./export";
import { Shelf } from "./Shelf";
import type { RawPage } from "./readers";
import {
  loadDocument,
  SUPPORTED_INPUT_LABEL,
  type LoadedDocument,
} from "./readers";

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

const ACCEPT_TYPES =
  ".pdf,image/*,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.log,.text";

function sliderValue(value: number | number[]): number {
  return Array.isArray(value) ? value[0] : value;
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
  const { session } = useAuth();
  const user = session?.user;
  const abort = useRef<AbortController>();
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [full, setFull] = useState(false);
  const [ready, setReady] = useState<RawPage>();
  const [exported, setExported] = useState<Layer[]>();
  const propsRef = useRef<HTMLDivElement>(null);
  const filesRef = useRef<HTMLDetailsElement>(null);
  const [droppedImage, setDroppedImage] = useState<File>();
  const editor = useEditor(
    documents,
    currentPage,
    setCurrentPage,
    user?.username ?? "",
    busy || loading,
  );
  const { scene, tab, selected } = editor;
  const { layers, sheets } = scene;
  const live = useRef(documents);
  live.current = documents;
  useEffect(
    () => () => {
      abort.current?.abort();
      live.current.forEach((d) => d.dispose?.());
    },
    [],
  );
  const inputRef = useRef<HTMLInputElement>(null);

  const pages = useMemo(
    () => documents.flatMap((doc) => doc.pages),
    [documents],
  );
  const hasText = useMemo(
    () =>
      pages.some((page) => page.prepare || (page.textItems?.length ?? 0) > 0),
    [pages],
  );
  const isPdfFormat = output.format === "pdf";

  useEffect(() => {
    const timer = setTimeout(
      () => saveSettings({ settings, presetKey, output }),
      250,
    );
    return () => clearTimeout(timer);
  }, [settings, presetKey, output]);

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, Math.max(0, pages.length - 1)));
  }, [pages.length]);

  const editing = pages.length > 0;
  const page = pages[currentPage];
  const marks = useMemo(() => layers.filter((l) => !l.hidden), [layers]);
  const signTab = tab === "签章";
  const listed = layers.filter(
    (l) =>
      ["signature", "stamp"].includes(l.asset.kind) === signTab &&
      (showAll || l.targets.has(page)),
  );
  const active = selected && listed.includes(selected) ? selected : undefined;
  const geo = useMemo(
    () =>
      page && (!page.prepare || ready === page)
        ? computePageGeometry(page, settings, currentPage)
        : undefined,
    [page, ready, settings, currentPage],
  );
  const dirty =
    editing && layers !== exported && (!!layers.length || !!exported?.length);
  useEffect(() => {
    if (!page?.prepare) {
      setReady(undefined);
      return;
    }
    let live = true;
    page.prepare().then(
      () => {
        if (live) setReady(page);
      },
      () => {
        if (live) addToast({ title: "页面读取失败", color: "danger" });
      },
    );
    return () => {
      live = false;
    };
  }, [page]);
  useEffect(() => {
    if (!editing) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function screen() {
      setFull(!!document.fullscreenElement);
    }
    function outside(e: Event) {
      const node = filesRef.current;
      if (node?.open && !node.contains(e.target as Node)) node.open = false;
    }
    screen();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("fullscreenchange", screen);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("fullscreenchange", screen);
      document.removeEventListener("pointerdown", outside);
    };
  }, [editing]);
  useEffect(() => {
    if (!dirty && !busy && !editor.pending && !editor.rangePending) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy, editor.pending, editor.rangePending]);
  function openTab(key: string) {
    if (busy || loading) return;
    if (editor.rangePending && key !== tab && !editor.allowDiscardRange())
      return;
    if (key !== tab) editor.cancelPlacement();
    setCollapsed(false);
    editor.setPanel(key !== tab || !editor.panel);
    editor.setTab(key);
  }
  function action(
    name: "copy" | "remove" | "replace" | "lock" | "up" | "down" | "properties",
  ) {
    if (!selected || busy || loading) return;
    if (name !== "properties" && editor.rangePending) {
      addToast({ title: "请先应用或取消页码范围", color: "warning" });
      return;
    }
    if (name === "properties") {
      editor.select(selected.id);
      setCollapsed(false);
      editor.setPanel(true);
      requestAnimationFrame(() =>
        propsRef.current?.scrollIntoView({ block: "start" }),
      );
    } else if (name === "lock")
      editor.update({ ...selected, locked: !selected.locked });
    else if (!selected.locked) {
      if (name === "remove") editor.remove();
      if (name === "copy") editor.duplicate();
      if (name === "replace") {
        editor.setReplace(true);
        editor.openStudio(
          selected.asset.kind === "template" ? "image" : selected.asset.kind,
        );
      }
      if (name === "up" || name === "down")
        editor.order(name === "up" ? 1 : -1);
    }
  }
  function setFiles(next: LoadedDocument[]) {
    const page = pages[currentPage];
    setCurrentPage(Math.max(0, next.flatMap((d) => d.pages).indexOf(page)));
    const extend =
      next.length > documents.length &&
      layers.some(
        (l) =>
          l.style.scope === "all" &&
          ["image", "template"].includes(l.asset.kind),
      ) &&
      window.confirm("将全页水印扩展到新增文件？签章仍只保留在原页面。");
    editor.changeFiles(next, extend);
    setExported(undefined);
    if (!next.length) {
      setCollapsed(false);
      setDroppedImage(undefined);
      setShowAll(false);
      editor.setPanel(false);
      editor.setTab("扫描");
      if (document.fullscreenElement) void document.exitFullscreen();
    }
    if (filesRef.current) filesRef.current.open = false;
    setDocuments(next);
  }

  function update(patch: Partial<ScanSettings>) {
    setSettings((previous) => ({ ...previous, ...patch }));
    setPresetKey("custom");
  }

  function updateOutput(patch: Partial<OutputSettings>) {
    setOutput((previous) => ({ ...previous, ...patch }));
  }

  async function addFiles(files: File[]) {
    if (busy || loading || !files.length || !editor.allowDiscardRange()) return;
    const controller = new AbortController();
    abort.current = controller;
    setLoading(true);
    setDroppedImage(undefined);
    const next = [...documents];
    for (const file of files) {
      try {
        const loaded = await loadDocument(file, controller.signal);
        next.push(loaded);
        if (controller.signal.aborted) break;
      } catch (error) {
        if (controller.signal.aborted) break;
        addToast({
          title: `无法读取 ${file.name}`,
          description: error instanceof Error ? error.message : String(error),
          color: "danger",
        });
      }
    }
    if (controller.signal.aborted)
      next.slice(documents.length).forEach((d) => d.dispose?.());
    else if (next.length !== documents.length) setFiles(next);
    setLoading(false);
  }

  function removeDocument(index: number) {
    const count = layers.filter((l) =>
      documents[index].pages.some((p) => l.targets.has(p)),
    ).length;
    if (
      count &&
      !window.confirm(`该文件包含 ${count} 个图层。移除后不能撤销，确定继续？`)
    )
      return;
    documents[index]?.dispose?.();
    setFiles(documents.filter((_, position) => position !== index));
  }

  function clearDocuments() {
    if (
      (dirty ||
        documents.length > 1 ||
        editor.pending ||
        editor.rangePending) &&
      !window.confirm("结束本次编辑并清空所有文档和图层？未导出的编辑将丢失。")
    )
      return;
    documents.forEach((doc) => doc.dispose?.());
    setFiles([]);
    setProgress(0);
  }

  async function generate() {
    if (!pages.length || busy || loading) return;
    if (editor.rangePending || editor.pending) {
      if (editor.rangePending) {
        setCollapsed(false);
        editor.setPanel(true);
      }
      addToast({
        title: editor.pending
          ? "请先放置或取消当前素材"
          : "请先应用或取消页码范围",
        color: "warning",
      });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    const snapshot = { ...scene, now: new Date() };
    setBusy(true);
    setProgress(0);
    try {
      const base = outputBaseName(snapshot, output.suffix);
      const blob = await exportDocument(
        pages,
        settings,
        output,
        snapshot,
        controller.signal,
        (percent, message) => {
          setProgress(percent);
          setPhase(message);
        },
      );
      controller.signal.throwIfAborted();
      downloadBlob(blob, `${base}.${isPdfFormat ? "pdf" : "zip"}`);
      setExported(layers);
      addToast({
        title: isPdfFormat
          ? `已生成 ${pages.length} 页扫描 PDF`
          : `已导出 ${pages.length} 张扫描图片`,
        color: "success",
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      addToast({
        title: "生成扫描件失败",
        description: error instanceof Error ? error.message : String(error),
        color: "danger",
      });
    } finally {
      setBusy(false);
      setPhase("");
      setProgress(0);
    }
  }

  const generateLabel = isPdfFormat
    ? `生成扫描 PDF（${pages.length} 页）`
    : `导出扫描图片包（${pages.length} 张）`;

  return (
    <div
      data-scan-workspace={editing || undefined}
      className={
        editing
          ? "fixed inset-0 z-50 flex flex-col gap-2 bg-default-50 p-2 sm:p-3"
          : "flex flex-col gap-4"
      }
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          if (!editor.studio && !editor.library) setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (busy || loading || editor.studio || editor.library) return;
        const files = Array.from(e.dataTransfer.files);
        if (editing && files.length === 1 && files[0].type.startsWith("image/"))
          setDroppedImage(files[0]);
        else void addFiles(files);
      }}
    >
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
      {dragging && (
        <div className="fixed inset-2 z-[60] pointer-events-none bg-primary-50/90 border-dashed border-2 border-primary text-primary grid place-items-center rounded-large">
          松开以添加文件
        </div>
      )}
      {!editing ? (
        <Card shadow="sm" className="border border-dashed border-default-300">
          <CardBody className="items-center gap-4 py-12 text-center">
            <h2 className="font-semibold text-xl">拖入文档，开始编辑扫描件</h2>
            <span className="text-sm text-default-500">
              支持 {SUPPORTED_INPUT_LABEL}
            </span>
            <div className="flex gap-2 flex-wrap justify-center">
              <Button
                color="primary"
                isLoading={loading}
                onPress={() => inputRef.current?.click()}
              >
                选择文件
              </Button>
              <Button
                variant="flat"
                isDisabled={loading}
                onPress={() =>
                  void addFiles([
                    new File(
                      [
                        "NiceTools     /     文档转扫描件\n\n\n工作台使用示例\n\n选择扫描风格，拖放签名或印章，添加文字水印。\n\n所有页面都在此浏览器本地处理。\n\n\n\n签名：________________________",
                      ],
                      "示例文档.txt",
                      { type: "text/plain" },
                    ),
                  ])
                }
              >
                试用示例
              </Button>
              <Button variant="light" onPress={() => editor.openLibrary({})}>
                我的素材库
              </Button>
            </div>
            <p className="text-xs text-default-500">
              原始文档与导出文件仅在本地处理。仅主动保存的个人素材及模板会加密上传。
            </p>
            {loading && (
              <Button size="sm" onPress={() => abort.current?.abort()}>
                取消读取
              </Button>
            )}
          </CardBody>
        </Card>
      ) : (
        <div className="flex items-center gap-1 sm:gap-2 shrink-0 rounded-large bg-content1 shadow-small p-2">
          <Button
            size="sm"
            variant="light"
            onPress={clearDocuments}
            isDisabled={busy || loading}
            className="min-w-0 px-2"
          >
            结束
          </Button>
          <details ref={filesRef} className="min-w-0 flex-1">
            <summary
              className="cursor-pointer truncate text-sm font-medium"
              title="管理文件"
            >
              {documents[0].name} · {pages.length} 页
            </summary>
            <div className="absolute inset-x-3 top-16 sm:right-auto sm:w-[480px] z-40 rounded-large border border-default-200 bg-content1 p-3 shadow-lg">
              <p className="text-xs text-default-500 mb-2">
                原文不上传。扫描副本不继承原 PDF
                数字签名，图片签章不是数字证书签名。
              </p>
              <Button
                size="sm"
                isDisabled={busy || loading}
                onPress={() => inputRef.current?.click()}
              >
                添加文件
              </Button>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-default-500">
                  按列表顺序合并输出
                </span>
                <Button
                  size="sm"
                  variant="light"
                  color="danger"
                  isDisabled={busy || loading}
                  onPress={clearDocuments}
                >
                  清空列表
                </Button>
              </div>
              <div className="grid gap-2 max-h-48 overflow-y-auto">
                {documents.map((doc, index) => (
                  <div
                    key={`${doc.name}-${index}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-medium bg-default-50 px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Chip size="sm" variant="flat">
                        {doc.pages.length} 页
                      </Chip>
                      <p
                        className="truncate text-sm text-default-700"
                        title={doc.name}
                      >
                        {doc.name}
                      </p>
                    </div>
                    <div className="flex gap-1">
                      {documents.length > 1 && (
                        <Button
                          size="sm"
                          variant="light"
                          isDisabled={busy || loading || !index}
                          onPress={() => {
                            if (!editor.allowDiscardRange()) return;
                            const next = [...documents];
                            next.splice(index, 1);
                            next.splice(index - 1, 0, doc);
                            setFiles(next);
                          }}
                        >
                          上移
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="light"
                        color="danger"
                        isDisabled={busy || loading}
                        onPress={() => removeDocument(index)}
                      >
                        移除
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </details>
          <Button
            size="sm"
            variant="flat"
            isDisabled={busy || loading}
            onPress={() => inputRef.current?.click()}
            className="hidden sm:flex"
          >
            ＋ 文件
          </Button>
          <Button
            size="sm"
            isDisabled={busy || loading || editor.rangePending}
            variant="light"
            className="min-w-0 px-2"
            onPress={() => editor.openLibrary({})}
          >
            素材库
          </Button>
          <Button
            size="sm"
            className="hidden lg:flex"
            variant="light"
            onPress={() => setCollapsed(!collapsed)}
          >
            {collapsed ? "展开设置" : "收起设置"}
          </Button>
          {document.fullscreenEnabled && (
            <Button
              size="sm"
              className="hidden sm:flex"
              variant="light"
              onPress={() =>
                void (
                  full
                    ? document.exitFullscreen()
                    : document.documentElement.requestFullscreen()
                ).catch(() => addToast({ title: "当前浏览器不支持全屏" }))
              }
            >
              {full ? "退出全屏" : "全屏"}
            </Button>
          )}
          <Button
            size="sm"
            color="primary"
            aria-label={busy ? "取消生成" : generateLabel}
            isDisabled={loading}
            onPress={() => (busy ? abort.current?.abort() : void generate())}
          >
            {busy ? "取消生成" : isPdfFormat ? "生成 PDF" : "导出图片包"}
          </Button>
        </div>
      )}
      {editing && loading && (
        <Button size="sm" onPress={() => abort.current?.abort()}>
          正在读取文件 · 取消
        </Button>
      )}
      {editing && busy && (
        <div className="px-3">
          <Progress
            label={phase || "准备文档"}
            value={progress}
            showValueLabel
            size="sm"
          />
        </div>
      )}
      {editing && droppedImage && (
        <div className="flex items-center flex-wrap gap-1 text-sm">
          <span className="truncate max-w-48">{droppedImage.name}</span>
          {(["signature", "stamp", "image"] as const).map((kind, i) => (
            <Button
              key={kind}
              size="sm"
              onPress={() => {
                editor.create(kind);
                editor.setInitialFile(droppedImage);
                setDroppedImage(undefined);
              }}
            >
              {["签名", "印章", "水印"][i]}
            </Button>
          ))}
          <Button size="sm" onPress={() => void addFiles([droppedImage])}>
            作为文档
          </Button>
          <Button
            size="sm"
            variant="light"
            onPress={() => setDroppedImage(undefined)}
          >
            取消
          </Button>
        </div>
      )}
      {editor.pending && (
        <div className="flex gap-2 items-center justify-center text-xs text-primary">
          <span className="min-w-0 truncate">
            点击页面放置 · {editor.pending.name}
          </span>
          <Switch
            className="shrink-0"
            size="sm"
            isSelected={editor.repeat}
            onValueChange={editor.setRepeat}
          >
            连续放置
          </Switch>
          <Button size="sm" variant="flat" onPress={editor.cancelPlacement}>
            {editor.repeat ? "结束放置" : "取消放置"}
          </Button>
        </div>
      )}
      {editing && (
        <div
          className={`flex flex-col-reverse min-h-0 flex-1 gap-2 lg:flex-row ${busy || loading ? "pointer-events-none opacity-70" : ""}`}
          ref={(el) => {
            el?.toggleAttribute("inert", busy || loading);
          }}
        >
          <Card
            shadow="sm"
            className={`border border-default-200 lg:w-[352px] lg:shrink-0 ${collapsed ? "lg:hidden" : ""} ${editor.panel ? "max-lg:max-h-[42dvh] max-lg:shrink-0" : "max-lg:hidden"}`}
          >
            <CardHeader className="gap-1 shrink-0">
              {!!pages.length && (
                <span className="flex-1 lg:hidden text-sm font-semibold">
                  {tab}设置
                </span>
              )}
              {["扫描", "签章", "水印", "导出"].map((t) => (
                <Button
                  className={`min-w-0 flex-1 ${pages.length ? "max-lg:hidden" : ""}`}
                  key={t}
                  size="sm"
                  variant="flat"
                  color={t === tab ? "primary" : "default"}
                  onPress={() => openTab(t)}
                >
                  {t}
                </Button>
              ))}
              {!!pages.length && (
                <Button
                  size="sm"
                  isIconOnly
                  className="lg:hidden"
                  aria-label="收起面板"
                  onPress={() => editor.setPanel(false)}
                >
                  ×
                </Button>
              )}
            </CardHeader>
            <CardBody
              key={tab}
              className="gap-4 overflow-y-auto overscroll-contain [&>*]:shrink-0"
            >
              {tab === "扫描" && (
                <>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Select
                      label="预设"
                      selectedKeys={[presetKey]}
                      disallowEmptySelection
                      onSelectionChange={(keys) => {
                        const next = Array.from(keys)[0] as string;
                        const preset = SCAN_PRESETS[next];
                        if (!preset) return;
                        setSettings({
                          ...preset,
                          paper: settings.paper,
                          dpi: settings.dpi,
                        });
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
                        update({
                          mode: Array.from(keys)[0] as ScanSettings["mode"],
                        })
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
                      description="自动保留每页原尺寸"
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
                        updateOutput({
                          format: Array.from(keys)[0] as OutputFormat,
                        })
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

                  <Switch
                    isSelected={settings.border}
                    onValueChange={(value) => update({ border: value })}
                  >
                    添加扫描边框
                  </Switch>

                  <Accordion variant="bordered" selectionMode="single">
                    <AccordionItem
                      key="tune"
                      aria-label="精细调节"
                      title="精细调节"
                    >
                      <div className="flex flex-col gap-5 pb-2">
                        <Slider
                          label={`旋转角度 ${settings.rotate.toFixed(1)}°`}
                          minValue={0}
                          maxValue={3}
                          step={0.1}
                          showTooltip
                          value={settings.rotate}
                          onChange={(value) =>
                            update({ rotate: sliderValue(value) })
                          }
                        />
                        <Slider
                          label={`旋转随机 ${settings.rotateVariance.toFixed(1)}°`}
                          minValue={0}
                          maxValue={1}
                          step={0.1}
                          showTooltip
                          value={settings.rotateVariance}
                          onChange={(value) =>
                            update({ rotateVariance: sliderValue(value) })
                          }
                        />
                        <Slider
                          label={`亮度 ${Math.round(settings.brightness * 100)}%`}
                          minValue={0.8}
                          maxValue={1.25}
                          step={0.01}
                          showTooltip
                          value={settings.brightness}
                          onChange={(value) =>
                            update({ brightness: sliderValue(value) })
                          }
                        />
                        <Slider
                          label={`对比度 ${Math.round(settings.contrast * 100)}%`}
                          minValue={0.8}
                          maxValue={1.6}
                          step={0.01}
                          showTooltip
                          value={settings.contrast}
                          onChange={(value) =>
                            update({ contrast: sliderValue(value) })
                          }
                        />
                        <Slider
                          label={`泛黄 ${Math.round(settings.yellowish * 100)}%`}
                          minValue={0}
                          maxValue={0.5}
                          step={0.01}
                          showTooltip
                          value={settings.yellowish}
                          onChange={(value) =>
                            update({ yellowish: sliderValue(value) })
                          }
                        />
                        <Slider
                          label={`模糊 ${settings.blur.toFixed(2)}`}
                          minValue={0}
                          maxValue={1.5}
                          step={0.05}
                          showTooltip
                          value={settings.blur}
                          onChange={(value) =>
                            update({ blur: sliderValue(value) })
                          }
                        />
                        <Slider
                          label={`噪点 ${Math.round(settings.noise * 100)}%`}
                          minValue={0}
                          maxValue={0.5}
                          step={0.01}
                          showTooltip
                          value={settings.noise}
                          onChange={(value) =>
                            update({ noise: sliderValue(value) })
                          }
                        />
                      </div>
                    </AccordionItem>
                  </Accordion>
                </>
              )}
              {(signTab || tab === "水印") && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      color="primary"
                      variant="flat"
                      isDisabled={editor.rangePending}
                      onPress={() =>
                        editor.create(signTab ? "signature" : "template")
                      }
                    >
                      {signTab ? "＋ 添加签名" : "＋ 文字水印"}
                    </Button>
                    <Button
                      color="primary"
                      variant="flat"
                      isDisabled={editor.rangePending}
                      onPress={() => editor.create(signTab ? "stamp" : "image")}
                    >
                      {signTab ? "＋ 添加印章" : "＋ 图片水印"}
                    </Button>
                  </div>
                  <Shelf
                    userId={user?.id}
                    local={editor.local}
                    onUse={editor.useAsset}
                    dragAsset={editor.dragAsset}
                    refreshKey={editor.refreshKey}
                    watermark={!signTab}
                  />
                  <div className="flex items-center justify-between text-xs">
                    <span>
                      {showAll ? "全部图层" : "本页图层"} · {listed.length}
                    </span>
                    <Button
                      size="sm"
                      variant="light"
                      onPress={() => setShowAll(!showAll)}
                    >
                      {showAll ? "只看本页" : "查看所有页"}
                    </Button>
                  </div>
                  <div className="flex flex-col gap-1 max-h-36 overflow-y-auto [&>*]:shrink-0">
                    {listed.map((l) => (
                      <Button
                        key={l.id}
                        variant="flat"
                        color={l === selected ? "primary" : "default"}
                        className="h-12 justify-start"
                        onPress={() => editor.select(l.id)}
                      >
                        {l.asset.graphic && (
                          <img
                            alt=""
                            className="h-8 w-12 rounded bg-white object-contain"
                            src={l.asset.graphic.png}
                          />
                        )}
                        <span className="min-w-0 text-left">
                          <span className="block truncate">
                            {l.hidden ? "[隐藏] " : l.locked ? "[锁定] " : ""}
                            {l.asset.name}
                          </span>
                          <span className="block truncate text-xs">
                            第 {pageList(l, sheets)} 页
                          </span>
                        </span>
                      </Button>
                    ))}
                  </div>
                  {active && geo && (
                    <>
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          isDisabled={active.locked || editor.rangePending}
                          onPress={() => editor.duplicate()}
                        >
                          复制
                        </Button>
                        <Button
                          size="sm"
                          isDisabled={active.locked || editor.rangePending}
                          onPress={() => {
                            editor.setReplace(true);
                            editor.openStudio(
                              signTab
                                ? active.asset.kind === "stamp"
                                  ? "stamp"
                                  : "signature"
                                : "image",
                            );
                          }}
                        >
                          替换素材
                        </Button>
                        <Button
                          size="sm"
                          isDisabled={active.locked || editor.rangePending}
                          color="danger"
                          variant="light"
                          onPress={editor.remove}
                        >
                          删除
                        </Button>
                      </div>
                      <div ref={propsRef} />
                      <Properties
                        onRangePending={editor.setRangePending}
                        key={`${active.id}:${currentPage}:${editor.rangeResetKey}`}
                        layer={active}
                        scene={scene}
                        current={currentPage}
                        geo={geo}
                        dpi={settings.dpi}
                        patch={editor.patch}
                        update={editor.update}
                        split={() => editor.duplicate(true)}
                        image={() => {
                          editor.setReplace(true);
                          editor.openStudio("image");
                        }}
                        save={(save) => editor.openLibrary({ save })}
                        order={editor.order}
                      />
                    </>
                  )}
                </>
              )}
              {tab === "导出" && (
                <>
                  <Select
                    label="输出格式"
                    selectedKeys={[output.format]}
                    disallowEmptySelection
                    onSelectionChange={(keys) =>
                      updateOutput({
                        format: Array.from(keys)[0] as OutputFormat,
                      })
                    }
                  >
                    {FORMAT_OPTIONS.map((option) => (
                      <SelectItem key={option.key}>{option.label}</SelectItem>
                    ))}
                  </Select>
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
                            onValueChange={(value) =>
                              updateOutput({ keepText: value })
                            }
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
                              updateOutput({
                                meta: { ...output.meta, title: value },
                              })
                            }
                          />
                          <Input
                            size="sm"
                            label="作者"
                            labelPlacement="outside"
                            placeholder="PDF 元数据 · 作者"
                            value={output.meta.author}
                            onValueChange={(value) =>
                              updateOutput({
                                meta: { ...output.meta, author: value },
                              })
                            }
                          />
                          <Input
                            size="sm"
                            label="主题"
                            labelPlacement="outside"
                            placeholder="PDF 元数据 · 主题"
                            value={output.meta.subject}
                            onValueChange={(value) =>
                              updateOutput({
                                meta: { ...output.meta, subject: value },
                              })
                            }
                          />
                          <Input
                            size="sm"
                            label="关键词"
                            labelPlacement="outside"
                            placeholder="PDF 元数据 · 关键词"
                            value={output.meta.keywords}
                            onValueChange={(value) =>
                              updateOutput({
                                meta: { ...output.meta, keywords: value },
                              })
                            }
                          />
                        </div>
                      </>
                    )}
                  </div>
                </>
              )}
            </CardBody>
            <div className="shrink-0 border-t border-default-100 p-3 space-y-2">
              {!!marks.length && (
                <details className="text-xs text-default-500">
                  <summary className="cursor-pointer">
                    {marks.filter((l) => l.asset.kind === "signature").length}{" "}
                    个签名 ·{" "}
                    {marks.filter((l) => l.asset.kind === "stamp").length}{" "}
                    个印章 ·{" "}
                    {
                      marks.filter((l) =>
                        ["template", "image"].includes(l.asset.kind),
                      ).length
                    }{" "}
                    个水印 · 查看范围
                  </summary>
                  <div className="max-h-24 overflow-auto">
                    {marks.map((l) => (
                      <Button
                        key={l.id}
                        size="sm"
                        variant="light"
                        className="max-w-full"
                        onPress={() => editor.select(l.id)}
                      >
                        <span className="truncate">
                          {l.asset.name} · 第 {pageList(l, sheets)} 页
                        </span>
                      </Button>
                    ))}
                  </div>
                </details>
              )}
              {settings.mode === "bw" &&
                marks.some((l) => l.style.stage !== "scan") && (
                  <p className="text-xs text-warning">
                    黑白扫描后叠加的图层会保留颜色。
                  </p>
                )}
              <p className="text-xs text-default-500">
                {settings.dpi} DPI · {pages.length} 页 · 本地处理
              </p>
            </div>
          </Card>
          <div className="flex-1 min-h-0 min-w-0">
            <Preview
              scene={scene}
              current={currentPage}
              go={editor.navigate}
              settings={settings}
              selected={selected}
              select={editor.select}
              change={editor.patch}
              pending={editor.pending}
              placementWidth={editor.placementWidth}
              placeAt={editor.placeAt}
              cancelPlacement={editor.cancelPlacement}
              dragAsset={editor.dragAsset}
              action={action}
              undo={() => editor.travel(true)}
              redo={() => editor.travel(false)}
              canUndo={editor.canUndo}
              canRedo={editor.canRedo}
            />
          </div>
        </div>
      )}
      {!!pages.length && (
        <div className="shrink-0 flex gap-1 bg-content1 shadow-small rounded-large p-1 lg:hidden">
          {["扫描", "签章", "水印", "导出"].map((t) => (
            <Button
              key={t}
              className="min-w-0 flex-1"
              variant="flat"
              color={t === tab ? "primary" : "default"}
              onPress={() => openTab(t)}
            >
              {t}
            </Button>
          ))}
        </div>
      )}
      {editor.studio && (
        <MaterialStudio
          kind={editor.studio}
          canSave={!!user}
          initialFile={editor.initialFile}
          initialAsset={editor.initialAsset}
          onClose={editor.closeStudio}
          onUse={editor.useAsset}
        />
      )}
      {editor.library && (
        <Library
          key={user?.id ?? "guest"}
          userId={user?.id}
          local={editor.local}
          setLocal={editor.setLocal}
          onClose={editor.closeLibrary}
          onUse={editor.useAsset}
          onCreate={editor.create}
          saveAsset={editor.library.save}
        />
      )}
    </div>
  );
}

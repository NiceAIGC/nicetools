import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import { Button, ButtonGroup, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Input } from "@heroui/react";
import type { Asset, Layer, Scene, Watermark } from "./layers";
import type { ScanSettings } from "./scan";
import { cameraFor, zoomAt } from "./preview-camera";
import type { Camera, Mode, View } from "./preview-camera";
import { usePreviewFrame } from "./preview-cache";
import { PreviewNavigation } from "./PreviewNavigation";
import { PreviewStage } from "./PreviewStage";

export type PreviewProps = {
  scene: Scene;
  current: number;
  settings: ScanSettings;
  selected?: Layer;
  select: (id?: number) => void;
  go: (page: number) => void;
  change: (patch: Partial<Watermark>) => void;
  pending?: Asset;
  placementWidth?: (asset: Asset) => number | undefined;
  placeAt: (asset: Asset, x: number, y: number) => void;
  cancelPlacement: () => void;
  dragAsset: MutableRefObject<Asset | undefined>;
  action: (name: "copy" | "remove" | "replace" | "lock" | "up" | "down" | "properties") => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
};

const modes: Mode[] = ["原文", "编辑预览", "并排对比"];

function ZoomControls({ camera, view, setView }: {
  camera: Camera;
  view: View;
  setView: (view: View) => void;
}) {
  const [value, setValue] = useState<string>();
  const { scale } = camera;
  const percent = Math.round(scale * 1000) / 10;
  return (
    <div className="flex items-center rounded-medium bg-default-100">
      <Button isIconOnly size="sm" variant="light" aria-label="缩小" title="缩小"
        onPress={() => setView(zoomAt(camera, scale / 1.2))}>−</Button>
      <Input size="sm" aria-label="缩放百分比" inputMode="decimal" enterKeyHint="go"
        value={value ?? String(percent)} onValueChange={setValue}
        onFocus={(e) => e.target.select()}
        onBlur={() => {
          const n = Number(value);
          if (Number.isFinite(n) && n > 0) setView(zoomAt(camera, n / 100));
          setValue(undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setValue(undefined);
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        endContent={<span className="text-xs text-default-500">%</span>}
        classNames={{ base: "w-[58px]", inputWrapper: "gap-0 px-0.5 shadow-none", input: "text-center tabular-nums" }} />
      <Dropdown placement="bottom-end" shouldBlockScroll={false}>
        <DropdownTrigger>
          <Button size="sm" variant="light" className="min-w-0 px-1.5" aria-label="缩放模式" title="缩放模式">
            <span className="hidden sm:inline">{view.zoom === "page" ? "整页" : view.zoom === "width" ? "适宽" : ""}</span>⌄
          </Button>
        </DropdownTrigger>
        <DropdownMenu aria-label="缩放模式" onAction={(key) => {
          if (key === "page" || key === "width") setView({ zoom: key });
          else setView(zoomAt(camera, Number(key) / 100));
        }}>
          <DropdownItem key="page">适应整页</DropdownItem>
          <DropdownItem key="width">适应宽度</DropdownItem>
          <DropdownItem key="100">实际大小 · 100%</DropdownItem>
          <DropdownItem key="150">150%</DropdownItem>
          <DropdownItem key="200">200%</DropdownItem>
          <DropdownItem key="400">400%</DropdownItem>
        </DropdownMenu>
      </Dropdown>
      <Button isIconOnly size="sm" variant="light" aria-label="放大" title="放大"
        onPress={() => setView(zoomAt(camera, scale * 1.2))}>＋</Button>
    </div>
  );
}

export function Preview(props: PreviewProps) {
  const { scene, current, settings, selected, pending, cancelPlacement, canUndo, canRedo, undo, redo } = props;
  const [mode, setMode] = useState<Mode>("编辑预览");
  const [view, setView] = useState<View>({ zoom: "page" });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const host = useRef<HTMLDivElement>(null);
  const detail = typeof view.zoom === "number" && view.zoom > 1;
  const { frame, cache, busy, error } = usePreviewFrame(scene.sheets, current, settings, detail);
  const camera = frame && size.width && size.height ? cameraFor(frame, mode, view, size) : undefined;
  useLayoutEffect(() => {
    const node = host.current!;
    const observer = new ResizeObserver(() => {
      setSize({ width: node.clientWidth, height: node.clientHeight });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (pending || selected) setMode("编辑预览");
  }, [pending, selected?.id]);
  useEffect(() => {
    setView((old) => old.origin ? { zoom: old.zoom } : old);
  }, [current, mode]);
  return (
    <section className="relative flex h-full min-h-0 min-w-0 flex-col gap-1.5 rounded-large border border-default-200 bg-content1 p-1.5 shadow-small sm:p-2">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1">
        <ButtonGroup size="sm" variant="flat">
          {modes.map((m) => (
            <Button key={m} aria-label={m} aria-pressed={mode === m} className="min-w-0 px-1.5 sm:px-2"
              color={mode === m ? "primary" : "default"}
              onPress={() => {
                if (pending && m !== "编辑预览") cancelPlacement();
                setMode(m);
              }}>
              {m === "并排对比" ? "对比" : m === "编辑预览" ? "编辑" : m}
            </Button>
          ))}
        </ButtonGroup>
        <ButtonGroup size="sm" variant="light">
          <Button isIconOnly aria-label="撤销" title="撤销" className="w-7 min-w-7 text-lg" isDisabled={!canUndo} onPress={undo}>↶</Button>
          <Button isIconOnly aria-label="重做" title="重做" className="w-7 min-w-7 text-lg" isDisabled={!canRedo} onPress={redo}>↷</Button>
        </ButtonGroup>
        {camera && <ZoomControls camera={camera} view={view} setView={setView} />}
      </div>
      <div ref={host} aria-busy={busy} className="relative min-h-0 flex-1 overflow-hidden rounded-medium bg-default-100">
        {frame && camera ? (
          <PreviewStage key={current} {...props} cache={cache} frame={frame} camera={camera}
            mode={mode} setMode={setMode} setView={setView} />
        ) : !error && (
          <div role="status" className="grid size-full place-items-center text-xs text-default-500">正在生成预览…</div>
        )}
        {busy && frame && <div role="status" className="pointer-events-none absolute right-2 top-2 rounded-full bg-content1/90 px-2 py-1 text-xs text-default-600">更新中…</div>}
        {error && <p role="alert" className="absolute inset-x-2 top-2 rounded-medium bg-content1 p-2 text-center text-xs text-danger">{error}</p>}
      </div>
      <PreviewNavigation scene={scene} current={current} cache={cache} go={props.go} />
    </section>
  );
}

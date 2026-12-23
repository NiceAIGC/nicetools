import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DragEvent, MouseEvent, PointerEvent } from "react";
import { anchorAt, styleFor } from "./layers";
import type { Asset } from "./layers";
import { layoutMark } from "./marks";
import { CanvasImage, ScannedPage, usePreviewMarks } from "./PreviewLayers";
import { PreviewSelection } from "./PreviewSelection";
import type { PreviewProps } from "./Preview";
import type { PreviewCache, PreviewFrame } from "./preview-cache";
import { zoomAt } from "./preview-camera";
import type { Camera, Mode, View } from "./preview-camera";
import { closestBox, hitTest, transformMark } from "./preview-transform";
import type { Draft, Handle, Point, Transform } from "./preview-transform";

type Props = PreviewProps & {
  cache: PreviewCache;
  frame: PreviewFrame;
  camera: Camera;
  mode: Mode;
  setMode: (mode: Mode) => void;
  setView: (view: View) => void;
};
type Gesture =
  | { type: "transform"; drag: Transform; draft?: Draft }
  | { type: "pinch"; center: Point; distance: number; camera: Camera }
  | { type: "pan"; start: Point; camera: Camera; deselect: boolean; moved: boolean }
  | { type: "place"; asset: Asset };

function midpoint(a: Point, b: Point) {
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
  };
}

const materialType = "application/x-nice-material";

export function PreviewStage({
  scene, selected, select, change, pending, cancelPlacement, placeAt, dragAsset, action,
  cache, frame: incoming, camera, mode, setMode, setView, placementWidth,
}: Props) {
  // A completed high-detail scan must not change the coordinate system mid-drag.
  const [held, setHeld] = useState<PreviewFrame>();
  const frame = held ?? incoming;
  const node = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture>();
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [hint, setHint] = useState<Point & { id: number }>();
  const [context, setContext] = useState<Point & { id: number }>();
  const [hover, setHover] = useState<{ asset: Asset; local: Point }>();
  const [material, setMaterial] = useState<Asset>();
  const [warning, setWarning] = useState("");
  const { geo, settings: { dpi } } = frame;
  const { paper, source } = camera;
  const ratio = paper.width / geo.outW;
  const editing = mode === "编辑预览";
  const asset = material ?? pending;
  const { rows, scan, candidate, error } = usePreviewMarks(scene, frame, asset, asset && placementWidth?.(asset));
  const active = selected && rows.find((row) => row.layer.id === selected.id);
  const chosen = active && closestBox(active.mark.boxes, {
    x: geo.outW * (hint?.id === active.layer.id ? hint.x : 0.5),
    y: geo.outH * (hint?.id === active.layer.id ? hint.y : 0.5),
  });
  const box = draft?.box ?? chosen;
  let live = draft?.mark;
  if (candidate && hover?.asset === candidate.layer.asset && editing && !space && !panning) {
    const point = toPage(hover.local);
    if (inside(point)) {
      const { layer } = candidate;
      const anchor = anchorAt(geo, layer.style.stage, point.x, point.y);
      live = layoutMark({ ...layer, style: { ...layer.style, ...anchor } }, candidate.sprite, geo, dpi);
    }
  }

  function local(e: { clientX: number; clientY: number }) {
    const bounds = node.current!.getBoundingClientRect();
    return { x: e.clientX - bounds.left, y: e.clientY - bounds.top };
  }
  function toPage(point: Point) {
    return { x: (point.x - paper.x) / ratio, y: (point.y - paper.y) / ratio };
  }
  function inside(point: Point) {
    return point.x >= 0 && point.y >= 0 && point.x <= geo.outW && point.y <= geo.outH;
  }
  function remember(point: Point, id: number) {
    setHint({ x: point.x / geo.outW, y: point.y / geo.outH, id });
  }
  function place(item: Asset, point: Point) {
    const { x, y } = anchorAt(geo, styleFor(item).stage, point.x, point.y);
    setHover(undefined);
    placeAt(item, x, y);
  }
  function resetGesture() {
    pointers.current.clear();
    setHeld(undefined);
    gesture.current = undefined;
    setDraft(undefined);
    setPanning(false);
    setWarning("");
  }
  useLayoutEffect(() => {
    resetGesture();
    setContext(undefined);
    setHover(undefined);
  }, [mode, pending]);
  useEffect(() => {
    if (!context) return;
    function away(e: globalThis.PointerEvent) {
      if (!(e.target as HTMLElement)?.closest("[data-controls]")) setContext(undefined);
    }
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [context]);
  useEffect(() => {
    const stop = () => {
      resetGesture();
      setSpace(false);
      setMaterial(undefined);
      setHover(undefined);
    };
    function keydown(e: KeyboardEvent) {
      if ((e.target as HTMLElement)?.closest("input,textarea,select,[contenteditable=true],[role=dialog],[role=menu],[role=listbox]")) return;
      if (e.key === "Escape") {
        setContext(undefined);
        stop();
      }
      if (e.code !== "Space" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!node.current?.matches(":hover, :focus") || (e.target as HTMLElement)?.closest("button:focus-visible")) return;
      e.preventDefault();
      setSpace(true);
    }
    function keyup(e: KeyboardEvent) {
      if (e.code === "Space") setSpace(false);
    }
    const dragEnd = () => {
      setMaterial(undefined);
      setHover(undefined);
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", stop);
    window.addEventListener("dragend", dragEnd);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", stop);
      window.removeEventListener("dragend", dragEnd);
    };
  }, []);
  useLayoutEffect(() => {
    const host = node.current!;
    function wheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (gesture.current) return;
        const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? camera.viewport.height : 1);
        setView(zoomAt(camera, camera.scale * Math.exp(-pixels * 0.002), local(e)));
      } else if (camera.scale > camera.fit + 0.001 && !gesture.current) {
        e.preventDefault();
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey ? 0 : e.deltaY;
        setView({ zoom: camera.scale, origin: { x: camera.origin.x - dx, y: camera.origin.y - dy } });
      } else return;
      setContext(undefined);
    }
    host.addEventListener("wheel", wheel, { passive: false });
    return () => host.removeEventListener("wheel", wheel);
  }, [camera, setView]);

  function start(e: PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    if (target.closest("[data-controls]") || e.button > 1) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const start = local(e);
    const point = toPage(start);
    const touches = pointers.current;
    touches.set(e.pointerId, start);
    setContext(undefined);
    if (touches.size >= 2) {
      const [a, b] = touches.values();
      gesture.current = { type: "pinch", ...midpoint(a, b), camera };
      setHeld(undefined);
      setDraft(undefined);
      setHover(undefined);
      setPanning(true);
      return;
    }
    if (!space && !e.button && editing) {
      if (pending && inside(point)) {
        gesture.current = { type: "place", asset: pending };
        setHover({ asset: pending, local: start });
        return;
      }
      const handle = target.dataset.handle as Handle | undefined;
      const hit = handle && active && chosen ? { row: active, box: chosen }
        : inside(point) ? hitTest(rows, point) : undefined;
      if (!pending && hit) {
        const { layer } = hit.row;
        remember(hit.box, layer.id);
        if (selected?.id !== layer.id) select(layer.id);
        if (!layer.locked) {
          setHeld(frame);
          gesture.current = { type: "transform", drag: { ...hit, start: point, handle: handle ?? "move" } };
          return;
        }
        if (e.pointerType !== "touch") return;
      }
    }
    const pan = space || e.button === 1 || e.pointerType === "touch" || !editing;
    const deselect = !space && !e.button && editing && !pending && !hitTest(rows, point);
    if (pan) {
      gesture.current = { type: "pan", camera, start, deselect, moved: false };
      setPanning(true);
    } else if (deselect) select();
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g && !pending) return;
    const localPoint = local(e);
    const point = toPage(localPoint);
    if (!g || !pointers.current.has(e.pointerId)) {
      if (pending && editing) setHover(inside(point) ? { asset: pending, local: localPoint } : undefined);
      return;
    }
    pointers.current.set(e.pointerId, localPoint);
    if (g.type === "pinch") {
      const [a, b] = pointers.current.values();
      const { distance, center } = midpoint(a, b);
      setView(zoomAt(g.camera, g.camera.scale * distance / g.distance, g.center, center));
    } else if (g.type === "pan") {
      const dx = localPoint.x - g.start.x, dy = localPoint.y - g.start.y;
      if (!g.moved && Math.hypot(dx, dy) < 3) return;
      g.moved = true;
      setView({ zoom: g.camera.scale, origin: { x: g.camera.origin.x + dx, y: g.camera.origin.y + dy } });
    } else if (g.type === "place") {
      setHover(inside(point) ? { asset: g.asset, local: localPoint } : undefined);
    } else {
      const { drag } = g;
      if (!g.draft && Math.hypot(point.x - drag.start.x, point.y - drag.start.y) * ratio < 2) return;
      try {
        const next = transformMark(drag, point, frame, e.altKey ? 0 : 6 / ratio, e.shiftKey);
        if (!next) return;
        g.draft = next;
        setDraft(next);
        setWarning("");
      } catch (cause) {
        setWarning(cause instanceof Error ? cause.message : "无法调整素材尺寸");
      }
    }
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (g?.type === "pinch" && pointers.current.size) {
      const [a, b] = pointers.current.values();
      gesture.current = b ? { type: "pinch", camera, ...midpoint(a, b) }
        : { type: "pan", camera, start: a, deselect: false, moved: false };
      return;
    }
    if (e.type === "pointerup") {
      if (g?.type === "transform" && g.draft && g.drag.row.layer.id === selected?.id) {
        remember(g.draft.box, selected.id);
        change(g.draft.patch);
      } else if (g?.type === "place") {
        const point = toPage(local(e));
        if (inside(point)) place(g.asset, point);
      } else if (g?.type === "pan" && g.deselect && !g.moved) select();
    }
    resetGesture();
  }

  function contextMenu(e: MouseEvent<HTMLDivElement>) {
    if (!editing) return;
    e.preventDefault();
    resetGesture();
    if (pending) {
      cancelPlacement();
      return;
    }
    const position = local(e);
    const point = toPage(position);
    const hit = inside(point) && hitTest(rows, point);
    if (!hit) {
      setContext(undefined);
      return;
    }
    const { id } = hit.box;
    select(id);
    remember(hit.box, id);
    setContext({ ...position, id });
  }
  function doubleClick(e: MouseEvent<HTMLDivElement>) {
    if (pending || (e.target as HTMLElement).closest("[data-controls]")) return;
    const position = local(e);
    const point = toPage(position);
    if (editing && inside(point) && hitTest(rows, point)) {
      action("properties");
      return;
    }
    setView(camera.scale > camera.fit + 0.001 ? { zoom: "page" }
      : zoomAt(camera, Math.max(1, camera.fit * 2), position));
  }
  function materialDrag(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes(materialType)) return;
    e.preventDefault();
    e.stopPropagation();
    const item = dragAsset.current;
    if (!item) return;
    if (!editing) setMode("编辑预览");
    const localPoint = local(e);
    const point = toPage(localPoint);
    if (e.type === "drop") {
      setMaterial(undefined);
      setHover(undefined);
      if (inside(point)) place(item, point);
      return;
    }
    e.dataTransfer.dropEffect = inside(point) ? "copy" : "none";
    setMaterial(item);
    setHover(inside(point) ? { asset: item, local: localPoint } : undefined);
  }

  return (
    <div ref={node} tabIndex={-1} aria-label="文档画布"
      className={`absolute inset-0 touch-none select-none outline-none ${panning ? "cursor-grabbing" : space || !editing ? "cursor-grab" : asset ? "cursor-crosshair" : ""}`}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
      onLostPointerCapture={finish} onPointerLeave={() => setHover(undefined)}
      onDoubleClick={doubleClick} onContextMenu={contextMenu}
      onDragEnter={materialDrag} onDragOver={materialDrag} onDrop={materialDrag}
      onDragLeave={(e) => {
        if (!e.dataTransfer.types.includes(materialType)) return;
        e.stopPropagation();
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        setMaterial(undefined);
        setHover(undefined);
      }}>
      {mode !== "编辑预览" && (
        <div className="absolute bg-white shadow-medium" style={{ left: source.x, top: source.y, width: source.width, height: source.height }}>
          <CanvasImage image={frame.source} label="原文预览" />
        </div>
      )}
      {mode !== "原文" && (
        <div className="absolute bg-white shadow-medium" style={{ left: paper.x, top: paper.y, width: paper.width, height: paper.height }}>
          <ScannedPage frame={frame} cache={cache} rows={rows} scan={scan} live={live} />
        </div>
      )}
      {editing && box && active && !asset && !space && !panning && (
        <PreviewSelection box={box} layer={active.layer} layers={scene.layers} camera={camera}
          ratio={ratio} draft={draft} context={context?.id === active.layer.id ? context : undefined}
          action={(name) => { setContext(undefined); action(name); }} />
      )}
      {(warning || error) && <p role="alert" className="pointer-events-none absolute inset-x-2 top-2 rounded-medium bg-content1 p-2 text-center text-xs text-danger">{warning || error}</p>}
      {!asset && !draft && !warning && !error && (
        <div className="pointer-events-none absolute inset-x-1 bottom-1 flex justify-center">
          <span className="truncate rounded-full bg-content1/85 px-2 py-0.5 text-[11px] text-default-600">
            {mode === "并排对比" ? "左侧原文 · 右侧扫描效果" : editing && selected
              ? selected.locked ? "图层已锁定" : <>拖动移动 · 四角缩放 · ↻ 旋转<span className="[@media(pointer:coarse)]:hidden"> · Alt 关闭吸附</span></>
              : <><span className="[@media(pointer:coarse)]:hidden">双击缩放 · Ctrl + 滚轮缩放 · 空格拖动画布</span><span className="hidden [@media(pointer:coarse)]:inline">双指缩放 · 拖动平移</span></>}
          </span>
        </div>
      )}
    </div>
  );
}

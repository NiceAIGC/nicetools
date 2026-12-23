import { useState } from "react";
import { Button } from "@heroui/react";
import type { Layer, Box } from "./layers";
import type { PreviewProps } from "./Preview";
import type { Camera } from "./preview-camera";
import type { Draft, Point } from "./preview-transform";
import { extents } from "./preview-transform";

type Action = Parameters<PreviewProps["action"]>[0];
const buttons: [Action, string][] = [
  ["properties", "属性"], ["copy", "复制"], ["lock", "锁定"], ["remove", "删除"],
  ["replace", "替换"], ["up", "上移"], ["down", "下移"],
];

function QuickActions({ layer, action, layers, context, anchor }: {
  layer: Layer;
  action: PreviewProps["action"];
  layers: Layer[];
  context?: Point;
  anchor: Point;
}) {
  const [expanded, setExpanded] = useState(false);
  const full = expanded || !!context;
  const peers = layers.filter((l) => l.style.stage === layer.style.stage);
  return (
    <div data-controls className="pointer-events-auto absolute z-10 flex w-[216px] max-w-full flex-wrap justify-center rounded-medium border border-default-200 bg-content1/95 p-0.5 shadow-medium"
      style={{
        left: `clamp(0px, ${context?.x ?? anchor.x - 108}px, 100% - 216px)`,
        top: `clamp(0px, ${context?.y ?? anchor.y}px, 100% - ${full ? 70 : 38}px)`,
      }} role="group" aria-label="图层快捷操作">
      {buttons.slice(0, full ? buttons.length : 4).map(([name, label]) => (
        <Button key={name} size="sm" variant="light" color={name === "remove" ? "danger" : "default"}
          className="min-w-0 px-2" isDisabled={
            (layer.locked && name !== "lock" && name !== "properties") ||
            (name === "down" && peers[0].id === layer.id) ||
            (name === "up" && peers[peers.length - 1].id === layer.id)
          } onPress={() => { setExpanded(false); action(name); }}>
          {name === "lock" && layer.locked ? "解锁" : label}
        </Button>
      ))}
      {!context && (
        <Button size="sm" variant="light" className="min-w-0 px-2" aria-expanded={expanded}
          aria-label={expanded ? "收起操作" : "更多操作"} onPress={() => setExpanded(!expanded)}>
          {expanded ? "收起" : "•••"}
        </Button>
      )}
    </div>
  );
}

export function PreviewSelection({ box, layer, camera, ratio, draft, context, action, layers }: {
  box: Box;
  layer: Layer;
  camera: Camera;
  ratio: number;
  draft?: Draft;
  context?: Point;
  action: PreviewProps["action"];
  layers: Layer[];
}) {
  const { paper, viewport } = camera;
  const center = { x: paper.x + box.x * ratio, y: paper.y + box.y * ratio };
  const half = extents(box);
  const top = center.y - half.y * ratio, bottom = center.y + half.y * ratio;
  const visible = center.x + half.x * ratio >= 0 && center.x - half.x * ratio <= viewport.width &&
    bottom >= 0 && top <= viewport.height;
  const rotateBelow = top < 45 && bottom + 50 < viewport.height;
  const xGuide = draft?.guides.x, yGuide = draft?.guides.y;
  const w = box.w * ratio, h = box.h * ratio;
  return (
    <div className="pointer-events-none absolute inset-0">
      {xGuide !== undefined && <div className="absolute border-l border-dashed border-secondary"
        style={{ top: paper.y, height: paper.height, left: paper.x + xGuide * ratio }} />}
      {yGuide !== undefined && <div className="absolute border-t border-dashed border-secondary"
        style={{ left: paper.x, width: paper.width, top: paper.y + yGuide * ratio }} />}
      <div data-handle="move" className={`pointer-events-auto absolute rounded-sm outline-2 outline-primary ${layer.locked ? "cursor-not-allowed outline-dashed" : "cursor-move"}`}
        style={{ left: center.x, top: center.y, width: w, height: h,
          transform: `translate(-50%, -50%) rotate(${box.angle}rad)` }}>
        {!layer.locked && (
          <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
            style={{ width: Math.max(w, 40), height: Math.max(h, 34) }}>
            {[0, 1].flatMap((x) => [0, 1].map((y) => (
              <span key={`${x}-${y}`} data-handle="resize" title="等比缩放"
                className={`pointer-events-auto absolute grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center ${x === y ? "cursor-nwse-resize" : "cursor-nesw-resize"}`}
                style={{ left: `${x * 100}%`, top: `${y * 100}%` }}>
                <span className="pointer-events-none size-[18px] rounded-full border-2 border-white bg-primary shadow-small" />
              </span>
            )))}
            <span data-handle="rotate" title="旋转 · Alt 关闭吸附"
              className={`pointer-events-auto absolute left-1/2 grid size-9 -translate-x-1/2 cursor-grab place-items-center ${rotateBelow ? "-bottom-12" : "-top-12"}`}>
              <span className="pointer-events-none grid size-6 place-items-center rounded-full border-2 border-white bg-primary text-sm leading-none text-white shadow-small">↻</span>
            </span>
          </div>
        )}
      </div>
      {draft ? (
        <div className="absolute whitespace-nowrap rounded-medium bg-foreground/90 px-2.5 py-1.5 text-xs tabular-nums text-background shadow-small"
          style={{ left: `clamp(4px, ${center.x - 80}px, 100% - 180px)`, top: `clamp(4px, ${top > 78 ? top - 78 : bottom + 26}px, 100% - 32px)` }}>
          {draft.label}
        </div>
      ) : visible && (
        <QuickActions key={layer.id} context={context} action={action} layer={layer} layers={layers}
          anchor={{ x: center.x, y: rotateBelow ? bottom + 52 : bottom + 60 < viewport.height ? bottom + 18 : top - 86 }} />
      )}
    </div>
  );
}

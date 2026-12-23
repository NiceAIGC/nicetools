import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { Button, Slider } from "@heroui/react";
import type { Graphic, Stroke } from "./layers";
import { drawStroke, drawStrokes, strokeTouches } from "./ink";
import { checker, encodeTrimmed } from "./studio-image";

const WIDTH = 960;
const HEIGHT = 440;
const MAX_STROKES = 1024;
const MAX_POINTS = 65536;
const COLORS = ["#111827", "#1d4ed8", "#b91c1c", "#047857", "#7c3aed"];
type Point = Stroke["points"][number];
type Active = {
  id: number;
  paint: number;
  stroke?: Stroke;
  before: Stroke[];
  limit: number;
  eraseFrom?: Point;
  pending: Point[];
};

export function useStudioPen(
  color: string,
  onError: (error: string) => void,
  initial?: Graphic,
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const work = useRef<{
    strokes: Stroke[];
    undo: Stroke[][];
    redo: Stroke[][];
  }>({ strokes: [], undo: [], redo: [] });
  const active = useRef<Active | null>(null);
  const frame = useRef(0);
  const [status, setStatus] = useState({ count: 0, undo: false, redo: false });
  const [width, setWidth] = useState(4);
  const [eraser, setEraser] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useEffect(() => {
    if (!initial?.strokes?.length) return;
    const k = Math.min(1, WIDTH / initial.width, HEIGHT / initial.height);
    const dx = (WIDTH - initial.width * k) / 2,
      dy = (HEIGHT - initial.height * k) / 2;
    work.current.strokes = initial.strokes.map((s) => ({
      ...s,
      width: s.width * k,
      points: s.points.map(([x, y, p]) => [x * k + dx, y * k + dy, p]),
    }));
    repaint();
    sync();
  }, [initial]);

  function sync() {
    const { strokes, undo, redo } = work.current;
    setStatus({
      count: strokes.length,
      undo: !!undo.length,
      redo: !!redo.length,
    });
  }

  function repaint() {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    drawStrokes(ctx, work.current.strokes);
  }

  function flush() {
    frame.current = 0;
    const action = active.current;
    if (!action) return;
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    if (action.stroke) {
      drawStroke(ctx, action.stroke, action.paint);
      action.paint = action.stroke.points.length;
    } else {
      let next = work.current.strokes;
      const before = next;
      for (const to of action.pending) {
        for (let i = next.length - 1; i >= 0; i--) {
          if (!strokeTouches(next[i], action.eraseFrom ?? to, to, 12)) continue;
          if (next === before) next = before.slice();
          next.splice(i, 1);
        }
        action.eraseFrom = to;
      }
      action.pending.length = 0;
      if (next !== before) {
        work.current.strokes = next;
        repaint();
      }
    }
  }

  function schedule() {
    if (!frame.current) frame.current = requestAnimationFrame(flush);
  }

  function append(event: PointerEvent<HTMLCanvasElement>, landscape: boolean) {
    const action = active.current;
    if (!action || action.id !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const rotated = landscape && matchMedia("(orientation: portrait)").matches;
    const points = action.stroke?.points ?? action.pending;
    const events = event.nativeEvent.getCoalescedEvents?.();
    for (const e of events?.length ? events : [event.nativeEvent]) {
      if (action.stroke && points.length >= action.limit) break;
      const u = (e.clientX - rect.left) / rect.width;
      const v = (e.clientY - rect.top) / rect.height;
      const x = Math.max(0, Math.min(1, rotated ? v : u)) * WIDTH;
      const y = Math.max(0, Math.min(1, rotated ? 1 - u : v)) * HEIGHT;
      const previous = points[points.length - 1] ?? action.eraseFrom;
      if (previous && Math.hypot(x - previous[0], y - previous[1]) < 0.65)
        continue;
      points.push([x, y, e.pressure || previous?.[2] || 0.5]);
    }
    schedule();
  }

  function start(event: PointerEvent<HTMLCanvasElement>, landscape: boolean) {
    if (!event.isPrimary || event.button !== 0 || active.current) return;
    const before = work.current.strokes;
    const points = eraser
      ? 0
      : before.reduce((sum, stroke) => sum + stroke.points.length, 0);
    if (!eraser && (before.length >= MAX_STROKES || points >= MAX_POINTS)) {
      onError("已达到笔迹上限，请擦除部分笔迹后继续。");
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setConfirmClear(false);
    onError("");
    active.current = {
      id: event.pointerId,
      before,
      paint: 0,
      limit: MAX_POINTS - points,
      pending: [],
      ...(!eraser ? { stroke: { color, width, points: [] } } : {}),
    };
    append(event, landscape);
  }

  function finish(event?: PointerEvent<HTMLCanvasElement>, landscape = false) {
    const action = active.current;
    if (!action || (event && action.id !== event.pointerId)) return;
    if (event?.type === "pointerup") append(event, landscape);
    cancelAnimationFrame(frame.current);
    flush();
    active.current = null;
    const { undo, redo } = work.current;
    if (action.stroke?.points.length)
      work.current.strokes = [...action.before, action.stroke];
    if (work.current.strokes !== action.before) {
      undo.push(action.before);
      redo.length = 0;
      sync();
    }
    if (action.stroke?.points.length === action.limit)
      onError("已达到笔迹上限，请擦除部分笔迹后继续。");
  }

  function history(redo: boolean) {
    finish();
    const w = work.current;
    const from = redo ? w.redo : w.undo,
      to = redo ? w.undo : w.redo;
    const previous = from.pop();
    if (!previous) return;
    to.push(w.strokes);
    w.strokes = previous;
    setConfirmClear(false);
    onError("");
    repaint();
    sync();
  }

  function clear() {
    finish();
    const w = work.current;
    if (w.strokes.length) {
      w.undo.push(w.strokes);
      w.redo.length = 0;
      w.strokes = [];
      repaint();
      sync();
    }
    setConfirmClear(false);
    onError("");
  }

  async function graphic() {
    finish();
    return canvas.current && work.current.strokes.length
      ? encodeTrimmed(canvas.current, work.current.strokes)
      : null;
  }

  return {
    canvas,
    status,
    width,
    setWidth,
    eraser,
    setEraser,
    confirmClear,
    setConfirmClear,
    start,
    append,
    finish,
    history,
    clear,
    graphic,
  };
}

export function StudioPen({
  pen,
  color,
  setColor,
  full,
  busy,
}: {
  pen: ReturnType<typeof useStudioPen>;
  color: string;
  setColor: (color: string) => void;
  full: boolean;
  busy: boolean;
}) {
  return (
    <section className={`flex min-h-0 flex-col gap-2 ${full ? "flex-1" : ""}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant={pen.eraser ? "flat" : "solid"}
          aria-pressed={!pen.eraser}
          onPress={() => pen.setEraser(false)}
        >
          画笔
        </Button>
        <Button
          size="sm"
          variant={pen.eraser ? "solid" : "flat"}
          aria-pressed={pen.eraser}
          onPress={() => pen.setEraser(true)}
        >
          整笔橡皮
        </Button>
        <Button
          size="sm"
          variant="flat"
          isDisabled={busy || !pen.status.undo}
          onPress={() => pen.history(false)}
        >
          撤销
        </Button>
        <Button
          size="sm"
          variant="flat"
          isDisabled={busy || !pen.status.redo}
          onPress={() => pen.history(true)}
        >
          重做
        </Button>
        <Button
          size="sm"
          variant="flat"
          isDisabled={busy || !pen.status.count}
          onPress={() => pen.setConfirmClear(true)}
        >
          清空
        </Button>
      </div>
      {pen.confirmClear && (
        <div
          className="flex flex-wrap items-center gap-2 text-sm"
          role="group"
          aria-label="确认清空笔迹"
        >
          <span>清空所有笔迹？</span>
          <Button size="sm" color="danger" onPress={pen.clear}>
            确认清空
          </Button>
          <Button
            size="sm"
            variant="light"
            onPress={() => pen.setConfirmClear(false)}
          >
            保留笔迹
          </Button>
        </div>
      )}
      <div
        className={`relative overflow-hidden rounded-xl border border-default-200 ${full ? "min-h-24 flex-1 [container-type:size]" : "aspect-[24/11] max-h-[45dvh] w-full"}`}
        style={checker}
      >
        <canvas
          ref={pen.canvas}
          width={WIDTH}
          height={HEIGHT}
          aria-label="手写签名画布"
          className={`absolute left-1/2 top-1/2 block aspect-[24/11] max-w-none -translate-x-1/2 -translate-y-1/2 touch-none ${pen.eraser ? "cursor-cell" : "cursor-crosshair"} ${full ? "w-[min(100cqw,218.18cqh)] portrait:w-[min(100cqh,218.18cqw)] portrait:rotate-90" : "h-full w-auto"}`}
          onPointerDown={(e) => {
            if (!busy) pen.start(e, full);
          }}
          onPointerMove={(e) => pen.append(e, full)}
          onPointerUp={(e) => pen.finish(e, full)}
          onPointerCancel={(e) => pen.finish(e, full)}
          onLostPointerCapture={(e) => pen.finish(e, full)}
        />
      </div>
      {!pen.eraser && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <div
            className="flex items-center gap-1.5"
            role="group"
            aria-label="笔画颜色"
          >
            {COLORS.map((shade) => (
              <Button
                key={shade}
                isIconOnly
                aria-pressed={shade === color}
                aria-label={`笔画颜色 ${shade}`}
                className="size-8 min-w-8 rounded-full border-2"
                style={{
                  backgroundColor: shade,
                  borderColor: color === shade ? "#949aaa" : "transparent",
                }}
                onPress={() => setColor(shade)}
              />
            ))}
            <input
              aria-label="自定义笔画颜色"
              className="size-8 cursor-pointer"
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
            />
          </div>
          <Slider
            size="sm"
            label="笔画粗细"
            minValue={1}
            maxValue={16}
            value={pen.width}
            className="min-w-28 max-w-52 flex-1"
            onChange={(v) => pen.setWidth(Array.isArray(v) ? v[0] : v)}
          />
        </div>
      )}
    </section>
  );
}

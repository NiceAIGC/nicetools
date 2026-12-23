import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { expandText, styleFor } from "./layers";
import type { Asset, Graphic, Layer, Mark, Scene } from "./layers";
import { decodeGraphic, layoutMark, markSprite } from "./marks";
import type { Sprite } from "./marks";
import { paintMark } from "./paint";
import type { PreviewCache, PreviewFrame } from "./preview-cache";

type RasterMark = Mark<HTMLCanvasElement>;
export type PreviewRow = {
  layer: Layer;
  text: string;
  image?: HTMLImageElement;
  sprite: Sprite;
  mark: RasterMark;
};

type Prepared = {
  frame: PreviewFrame;
  rows: PreviewRow[];
  scan: RasterMark[];
  candidate?: PreviewRow;
};

// Keep only this page's sprites. A change of anchor, opacity, pattern or layer order
// reuses the raster; a change to an unrelated layer also reuses the exact scan pass.
export function usePreviewMarks(scene: Scene, frame: PreviewFrame, asset?: Asset, width?: number) {
  const previous = useRef<Prepared>();
  const decoded = useRef(new WeakMap<Graphic, HTMLImageElement | Error>());
  const [revision, setRevision] = useState(0);
  const prepared = useMemo(() => {
    const { geo, settings: { dpi }, page, index } = frame;
    const last = previous.current;
    const missing = new Set<Graphic>();
    let error = "";
    const cache = new Map(last?.rows.map((row) => [row.layer.id, row]));
    if (last?.candidate) cache.set(-1, last.candidate);
    function prepare(layer: Layer): PreviewRow | undefined {
      try {
        const g = layer.asset.graphic;
        const image = g && !g.strokes?.length ? decoded.current.get(g) : undefined;
        if (image instanceof Error) throw image;
        if (g && !g.strokes?.length && !image) {
          missing.add(g);
          return;
        }
        const s = layer.style;
        const text = expandText(s, scene, scene.sheets[index]);
        const old = cache.get(layer.id);
        const o = old?.layer.style;
        if (old && last?.frame === frame && old.layer === layer && old.text === text) return old;
        const sprite = old && o && old.text === text && old.layer.asset.graphic === g &&
          last?.frame.settings.dpi === dpi && o.width === s.width && o.pt === s.pt &&
          o.font === s.font && o.bold === s.bold && o.italic === s.italic &&
          o.leading === s.leading && o.align === s.align && o.color === s.color
          ? old.sprite : markSprite(layer, text, dpi, image);
        const mark = old?.sprite === sprite && o === s && last?.frame === frame
          ? old.mark : layoutMark(layer, sprite, geo, dpi);
        return { layer, text, image, sprite, mark };
      } catch (cause) {
        error ||= cause instanceof Error ? cause.message : "素材预览失败";
      }
    }
    const byStage: Record<Layer["style"]["stage"], PreviewRow[]> = { scan: [], color: [], after: [] };
    for (const layer of scene.layers) {
      if (layer.hidden || !layer.targets.has(page)) continue;
      const row = prepare(layer);
      if (row) byStage[row.mark.stage].push(row);
    }
    const scan = last && last.scan.length === byStage.scan.length &&
      last.scan.every((mark, i) => mark === byStage.scan[i].mark)
      ? last.scan : byStage.scan.map((row) => row.mark);
    let candidate: PreviewRow | undefined;
    if (asset) {
      const style = styleFor(asset);
      if (width !== undefined) style.width = width;
      candidate = prepare({ id: -1, asset, style, targets: new Set([page]), locked: false, hidden: false });
    }
    return {
      frame, candidate, scan, missing, error,
      rows: [...byStage.scan, ...byStage.color, ...byStage.after],
    };
  }, [scene, frame, asset, width, revision]);
  useLayoutEffect(() => {
    previous.current = prepared;
    let live = true;
    for (const graphic of prepared.missing) {
      void decodeGraphic(graphic).then(
        (image) => decoded.current.set(graphic, image),
        () => decoded.current.set(graphic, new Error("素材图片无法解码，请替换图片")),
      ).then(() => {
        if (live) setRevision((n) => n + 1);
      });
    }
    return () => { live = false; };
  }, [prepared]);
  return prepared;
}

export function CanvasImage({ image, label }: { image: HTMLCanvasElement; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = host.current!;
    node.replaceChildren(image);
    return () => node.replaceChildren();
  }, [image]);
  return (
    <div ref={host} aria-label={label} role="img"
      className="absolute inset-0 pointer-events-none [&>canvas]:size-full" />
  );
}

function Overlay({ frame, marks }: { frame: PreviewFrame; marks: RasterMark[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const mark of marks) paintMark(ctx, mark);
  }, [marks, frame]);
  return <canvas ref={ref} width={frame.geo.outW} height={frame.geo.outH}
    aria-hidden className="pointer-events-none absolute inset-0 size-full" />;
}

type Fusion = { frame: PreviewFrame; scan: RasterMark[]; canvas: HTMLCanvasElement };

export function ScannedPage({ frame, cache, rows, scan, live }: {
  frame: PreviewFrame;
  cache: PreviewCache;
  rows: PreviewRow[];
  scan: RasterMark[];
  live?: RasterMark;
}) {
  const [fusion, setFusion] = useState<Fusion>();
  const [failed, setFailed] = useState(false);
  const activeId = live?.boxes[0]?.id;
  const editingScan = live?.stage === "scan" && activeId !== -1;
  const fused = !editingScan && fusion?.frame === frame && fusion.scan === scan
    ? fusion.canvas : undefined;
  useEffect(() => {
    setFailed(false);
    if (!scan.length) {
      setFusion(undefined);
      return;
    }
    if (editingScan || fused) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void cache.paint(frame, scan, () => active).then((canvas) => {
        if (active && canvas) setFusion({ frame, scan, canvas });
      }, () => { if (active) setFailed(true); });
    }, 160);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [frame, cache, scan, editingScan, fused]);

  // Split at the dragged layer, not at the top. This preserves stacking while only
  // clearing and drawing one transparent surface on each pointer move.
  const { below, above } = useMemo(() => {
    const below: RasterMark[] = [], above: RasterMark[] = [];
    let target = below;
    for (const { layer, mark } of rows) {
      if (layer.id === activeId) target = above;
      else if (!fused || mark.stage !== "scan") target.push(mark);
    }
    return { below, above };
  }, [rows, activeId, fused]);
  const moving = useMemo(() => live && [live], [live]);
  return (
    <>
      <CanvasImage image={fused ?? frame.base} label="扫描效果" />
      {!!below.length && <Overlay frame={frame} marks={below} />}
      {moving && <Overlay frame={frame} marks={moving} />}
      {!!above.length && <Overlay frame={frame} marks={above} />}
      {failed && <span role="alert" className="absolute left-0 top-0 bg-content1 p-1 text-xs text-danger">签章扫描预览失败</span>}
    </>
  );
}

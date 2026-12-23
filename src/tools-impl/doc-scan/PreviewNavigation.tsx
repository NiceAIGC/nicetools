import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, ButtonGroup, Input } from "@heroui/react";
import type { RawPage } from "./readers";
import type { Scene, Sheet } from "./layers";
import type { PreviewCache } from "./preview-cache";

type Props = {
  scene: Scene;
  current: number;
  go: (page: number) => void;
  cache: PreviewCache;
};

const step = 54;
const badges = { signature: "签", stamp: "章", image: "水", template: "水" };

const Thumbnail = memo(function Thumbnail({ page, cache }: { page: RawPage; cache: PreviewCache }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    const node = ref.current!;
    node.hidden = false;
    node.width = 0;
    async function draw() {
      const image = await cache.thumbnail(page, () => live);
      if (!live || !image) return;
      node.width = image.width;
      node.height = image.height;
      node.getContext("2d")?.drawImage(image, 0, 0);
    }
    void draw().catch(() => { if (live) node.hidden = true; });
    return () => { live = false; };
  }, [page, cache]);
  return <canvas ref={ref} aria-hidden className="max-h-10 max-w-10 bg-white shadow-small" />;
});

function Filmstrip({ current, scene, go, cache }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: current, end: current + 1 });
  const count = scene.sheets.length;
  useLayoutEffect(() => {
    const node = strip.current!;
    function measure() {
      const start = Math.max(0, Math.floor(node.scrollLeft / step) - 2);
      const end = Math.min(count, Math.ceil((node.scrollLeft + node.clientWidth) / step) + 2);
      setRange((old) => old.start === start && old.end === end ? old : { start, end });
    }
    function follow() {
      const x = current * step;
      if (x < node.scrollLeft || x + step > node.scrollLeft + node.clientWidth) {
        node.scrollLeft = x - (node.clientWidth - step) / 2;
      }
      measure();
    }
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(node);
    node.addEventListener("scroll", measure);
    return () => {
      node.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [current, count]);
  return (
    <div ref={strip} className="shrink-0 overflow-x-auto overscroll-x-contain [scrollbar-width:thin]" aria-label="页面缩略图">
      <div className="relative h-16" style={{ width: count * step }}>
        {scene.sheets.slice(range.start, range.end).map(({ page, index }) => {
          const marked = new Set<string>();
          for (const layer of scene.layers) {
            if (!layer.hidden && layer.targets.has(page)) marked.add(badges[layer.asset.kind]);
          }
          const labels = [...marked].join("");
          return (
            <Button key={index} size="sm" variant="flat" color={index === current ? "primary" : "default"}
              aria-current={index === current ? "page" : undefined}
              aria-label={`第 ${index + 1} 页${labels ? `，标注：${labels}` : ""}`}
              className="absolute top-0.5 h-[60px] w-12 min-w-0 flex-col gap-0 p-0"
              style={{ left: index * step + 3 }} onPress={() => go(index)}>
              <Thumbnail page={page} cache={cache} />
              {labels && <span className="absolute right-0.5 top-0.5 rounded bg-primary px-1 text-[10px] leading-[15px] text-primary-foreground">{labels}</span>}
              <span className="tabular-nums">{index + 1}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function Jump({ current, count, go }: { current: number; count: number; go: Props["go"] }) {
  const [value, setValue] = useState<string>();
  const number = Number(value);
  const valid = Number.isInteger(number) && number > 0 && number <= count;
  return (
    <div className="flex items-center gap-1 text-xs tabular-nums text-default-600">
      <Input size="sm" aria-label="跳转页码" inputMode="numeric" enterKeyHint="go"
        value={value ?? String(current + 1)} onValueChange={setValue}
        onFocus={(e) => e.target.select()} isInvalid={!!value && !valid}
        onBlur={() => {
          if (valid && number !== current + 1) go(number - 1);
          setValue(undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setValue(undefined);
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        classNames={{ base: "w-12", inputWrapper: "px-1", input: "text-center tabular-nums" }} />
      <span>/ {count}</span>
    </div>
  );
}

export const PreviewNavigation = memo(function PreviewNavigation(props: Props) {
  const { scene, current, go } = props;
  const [expanded, setExpanded] = useState(() => !window.matchMedia("(max-height: 560px)").matches);
  const count = scene.sheets.length;
  const [prev, next] = useMemo(() => {
    const layers = scene.layers.filter((l) => !l.hidden);
    if (!layers.length) return [-1, -1];
    function marked({ page }: Sheet) {
      return layers.some((layer) => layer.targets.has(page));
    }
    let before = current - 1, after = current + 1;
    while (before >= 0 && !marked(scene.sheets[before])) before--;
    while (after < count && !marked(scene.sheets[after])) after++;
    return [before, after === count ? -1 : after];
  }, [current, scene, count]);
  if (count === 1) return null;
  return (
    <>
      <nav aria-label="预览翻页" className="flex shrink-0 flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          <ButtonGroup size="sm" variant="light">
            <Button isIconOnly className="w-7 min-w-7" aria-label="首页" title="首页" isDisabled={!current} onPress={() => go(0)}>«</Button>
            <Button isIconOnly className="w-7 min-w-7" aria-label="上一页" title="上一页" isDisabled={!current} onPress={() => go(current - 1)}>‹</Button>
          </ButtonGroup>
          <Jump key={current} current={current} count={count} go={go} />
          <ButtonGroup size="sm" variant="light">
            <Button isIconOnly className="w-7 min-w-7" aria-label="下一页" title="下一页" isDisabled={current === count - 1} onPress={() => go(current + 1)}>›</Button>
            <Button isIconOnly className="w-7 min-w-7" aria-label="末页" title="末页" isDisabled={current === count - 1} onPress={() => go(count - 1)}>»</Button>
          </ButtonGroup>
        </div>
        <div className="flex items-center gap-1">
          <ButtonGroup size="sm" variant="flat">
            <Button className="min-w-0 px-1 sm:px-1.5" aria-label="上一个标注页" title="上一个标注页" isDisabled={prev < 0} onPress={() => go(prev)}>‹ 标注</Button>
            <Button className="min-w-0 px-1 sm:px-1.5" aria-label="下一个标注页" title="下一个标注页" isDisabled={next < 0} onPress={() => go(next)}>标注 ›</Button>
          </ButtonGroup>
          <Button size="sm" variant="light" className="min-w-0 px-1.5" aria-expanded={expanded}
            aria-label={`${expanded ? "收起" : "显示"}缩略图`} onPress={() => setExpanded(!expanded)}>
            缩略图<span className="hidden sm:inline">{expanded ? "⌄" : "⌃"}</span>
          </Button>
        </div>
      </nav>
      {expanded && <Filmstrip {...props} />}
    </>
  );
});

import { useEffect, useMemo, useRef, useState } from "react";
import { addToast } from "@heroui/react";
import { defaults, pageList, styleFor, targetsFor } from "./layers";
import type { Asset, Kind, Layer, Watermark } from "./layers";
import type { LoadedDocument } from "./readers";

type History = { past: Layer[][]; layers: Layer[]; future: Layer[][] };
const empty: History = { past: [], layers: [], future: [] };
export function useEditor(
  documents: LoadedDocument[],
  current: number,
  go: (n: number) => void,
  username: string,
  busy: boolean,
) {
  const [history, setHistory] = useState(empty);
  const { layers, past, future } = history;
  const [id, selectId] = useState<number>();
  const [pending, setPending] = useState<Asset>();
  const [repeat, setRepeat] = useState(false);
  const [initialFile, setInitialFile] = useState<File>();
  const [initialAsset, setInitialAsset] = useState<Asset>();
  const [rangePending, setRangePending] = useState(false);
  const [refreshKey, refresh] = useState(0);
  const dragAsset = useRef<Asset>();
  const gesture = useRef<{ key: string; time: number }>();
  const sizes = useRef(new WeakMap<Asset, number>());
  const cloudSizes = useRef(new Map<number, number>());
  const [local, setLocal] = useState<Asset[]>([]);
  const [rangeResetKey, resetRange] = useState(0);
  const [studio, openStudio] = useState<Exclude<Kind, "template">>();
  const [library, openLibrary] = useState<{ save?: Asset }>();
  const [tab, setTab] = useState("扫描");
  const [panel, setPanel] = useState(false);
  const [replace, setReplace] = useState(false);
  const serial = useRef(0);
  const sheets = useMemo(() => {
    let index = 0;
    return documents.flatMap((file, fileIndex) =>
      file.pages.map((page, i) => ({
        page,
        file,
        fileIndex,
        index: index++,
        last: i === file.pages.length - 1,
      })),
    );
  }, [documents]);
  const scene = useMemo(
    () => ({ layers, sheets, username, now: new Date() }),
    [layers, sheets, username],
  );
  const selected = layers.find(
    (l) => l.id === id && l.targets.has(sheets[current]?.page),
  );
  function commit(next: Layer[], key?: string) {
    const time = performance.now();
    const merge =
      key && gesture.current?.key === key && time - gesture.current.time < 850;
    gesture.current = key ? { key, time } : undefined;
    setHistory({
      past: merge ? past : [...past.slice(-49), layers],
      layers: next,
      future: [],
    });
  }
  useEffect(() => {
    function boundary() {
      gesture.current = undefined;
    }
    window.addEventListener("pointerdown", boundary, true);
    window.addEventListener("focusin", boundary, true);
    return () => {
      window.removeEventListener("pointerdown", boundary, true);
      window.removeEventListener("focusin", boundary, true);
    };
  }, []);
  function cancelPlacement() {
    setPending(undefined);
    setRepeat(false);
  }
  function allowDiscardRange() {
    return !rangePending || window.confirm("放弃尚未应用的页码范围？");
  }
  function navigate(n: number) {
    if (n === current || !allowDiscardRange()) return;
    if (!selected?.targets.has(sheets[n].page)) selectId(undefined);
    cancelPlacement();
    gesture.current = undefined;
    go(n);
  }
  function select(key?: number) {
    if (id !== key && !allowDiscardRange()) return;
    selectId(key);
    cancelPlacement();
    gesture.current = undefined;
    const l = layers.find((l) => l.id === key);
    if (l) {
      setTab(["stamp", "signature"].includes(l.asset.kind) ? "签章" : "水印");
      if (!l.targets.has(sheets[current]?.page))
        go(
          Math.max(
            0,
            sheets.findIndex((s) => l.targets.has(s.page)),
          ),
        );
    }
  }
  function travel(back: boolean) {
    const stack = back ? past : future;
    if (!stack.length || !allowDiscardRange()) return;
    resetRange((n) => n + 1);
    setHistory(
      back
        ? {
            layers: stack[stack.length - 1],
            past: past.slice(0, -1),
            future: [...future, layers],
          }
        : {
            layers: stack[stack.length - 1],
            past: [...past, layers],
            future: future.slice(0, -1),
          },
    );
    cancelPlacement();
    gesture.current = undefined;
  }
  function update(layer: Layer) {
    commit(layers.map((l) => (l.id === layer.id ? layer : l)));
  }
  function patch(p: Partial<Watermark>) {
    if (!selected || selected.locked) return;
    const style = { ...selected.style, ...p };
    const targets = p.scope
      ? targetsFor(style, sheets, current)
      : selected.targets;
    if (!targets.size) {
      addToast({ title: "范围内没有可用页面", color: "warning" });
      return;
    }
    const fields = Object.keys(p) as (keyof Watermark)[];
    if (!p.scope && fields.every((k) => Object.is(p[k], selected.style[k])))
      return;
    if (p.width) {
      sizes.current.set(selected.asset, p.width);
      if (selected.asset.cloudId)
        cloudSizes.current.set(selected.asset.cloudId, p.width);
    }
    const key = fields.every((k) =>
      [
        "x",
        "y",
        "width",
        "angle",
        "opacity",
        "text",
        "custom",
        "pt",
        "gapX",
        "gapY",
        "color",
        "leading",
        "count",
      ].includes(k),
    )
      ? `${selected.id}:${fields.join()}`
      : undefined;
    commit(
      layers.map((l) => (l === selected ? { ...l, style, targets } : l)),
      key,
    );
    if (!targets.has(sheets[current].page))
      go(sheets.findIndex((s) => targets.has(s.page)));
  }
  function closeLibrary() {
    openLibrary(undefined);
    refresh((n) => n + 1);
  }
  function closeStudio() {
    openStudio(undefined);
    setInitialFile(undefined);
    setInitialAsset(undefined);
    setReplace(false);
  }
  function remember(asset: Asset) {
    setLocal((items) => [
      asset,
      ...items.filter(
        (a) =>
          a !== asset &&
          !(asset.cloudId && a.cloudId === asset.cloudId) &&
          !(
            asset.kind !== "template" &&
            a.kind === asset.kind &&
            a.graphic?.png === asset.graphic?.png
          ),
      ),
    ]);
  }
  function useAsset(asset: Asset, save = false) {
    if (!allowDiscardRange()) return;
    closeStudio();
    if (library) closeLibrary();
    if (save) openLibrary({ save: asset });
    remember(asset);
    if (replace && selected && asset.graphic) {
      update({
        ...selected,
        asset: { ...selected.asset, graphic: asset.graphic },
      });
      setReplace(false);
      return;
    }
    if (!sheets.length) {
      addToast({ title: "已加入本次素材，请添加文档后从素材库使用" });
      return;
    }
    cancelPlacement();
    if (asset.kind === "signature" || asset.kind === "stamp") {
      setPending(asset);
      selectId(undefined);
      setTab("签章");
      setPanel(false);
      return;
    }
    placeAt(asset);
  }
  function placementWidth(asset: Asset) {
    return asset.cloudId
      ? cloudSizes.current.get(asset.cloudId)
      : sizes.current.get(asset);
  }
  function placeAt(asset: Asset, x?: number, y?: number) {
    if (asset !== pending && x !== undefined && !allowDiscardRange()) return;
    const style = styleFor(asset);
    if (x !== undefined && y !== undefined) {
      style.x = x;
      style.y = y;
      if (asset !== pending) remember(asset);
    }
    style.width = placementWidth(asset) ?? style.width;
    const targets = targetsFor(style, sheets, current);
    if (!targets.size) {
      style.scope = "current";
      targets.add(sheets[current].page);
      addToast({ title: "原模板范围无效，已改为当前页", color: "warning" });
    }
    const layer = {
      asset,
      style,
      targets,
      id: ++serial.current,
      locked: false,
      hidden: false,
    };
    commit([...layers, layer]);
    selectId(layer.id);
    const sign = asset.kind === "signature" || asset.kind === "stamp";
    setTab(sign ? "签章" : "水印");
    setPanel(!sign);
    if (!repeat || asset !== pending) cancelPlacement();
    if (!targets.has(sheets[current].page))
      go(sheets.findIndex((s) => targets.has(s.page)));
  }
  function create(kind: Kind, initial?: Asset) {
    setInitialAsset(initial);
    if (library) closeLibrary();
    cancelPlacement();
    setReplace(false);
    if (kind === "template")
      useAsset({ kind, name: "文字水印", template: defaults });
    else openStudio(kind);
  }
  function duplicate(split = false) {
    if (!selected || selected.locked) return;
    const page = sheets[current].page;
    const remaining = new Set(selected.targets);
    remaining.delete(page);
    const list = split
      ? layers.map((l) =>
          l !== selected
            ? l
            : {
                ...l,
                targets: remaining,
                style: {
                  ...l.style,
                  scope: "custom" as const,
                  range: pageList({ ...l, targets: remaining }, sheets),
                },
              },
        )
      : layers;
    const copy = {
      ...selected,
      id: ++serial.current,
      style: { ...selected.style },
      targets: split ? new Set([page]) : selected.targets,
    };
    if (split) copy.style.scope = "current";
    else
      copy.style.y =
        copy.style.y > 0.92 ? copy.style.y - 0.05 : copy.style.y + 0.05;
    commit([...list, copy]);
    selectId(copy.id);
  }
  function remove() {
    if (selected && !selected.locked) {
      commit(layers.filter((l) => l !== selected));
      select();
    }
  }
  function order(step: number) {
    if (!selected) return;
    const peers = layers.filter((l) => l.style.stage === selected.style.stage);
    const target =
      peers[
        Math.max(0, Math.min(peers.length - 1, peers.indexOf(selected) + step))
      ];
    if (target === selected) return;
    const next = layers.filter((l) => l !== selected);
    next.splice(layers.indexOf(target), 0, selected);
    commit(next);
  }
  function changeFiles(next: LoadedDocument[], extend = false) {
    const nextSheets = next.flatMap((file, fileIndex) =>
      file.pages.map((page, i) => ({
        file,
        fileIndex,
        page,
        index: i,
        last: i === file.pages.length - 1,
      })),
    );
    const pages = new Set(nextSheets.map((s) => s.page));
    const retained = layers.flatMap((l) => {
      const targets = new Set([...l.targets].filter((page) => pages.has(page)));
      if (
        extend &&
        l.style.scope === "all" &&
        ["template", "image"].includes(l.asset.kind)
      )
        return [{ ...l, targets: pages }];
      if (!targets.size) return [];
      const style = {
        ...l.style,
        scope: "custom" as const,
        range: pageList({ ...l, targets }, nextSheets),
      };
      return [{ ...l, targets, style }];
    });
    if (retained.length && !extend)
      addToast({
        title: "文档已变更，图层仍绑定原页面，请确认页码范围",
        color: "warning",
      });
    setHistory({ ...empty, layers: retained });
    selectId(undefined);
    cancelPlacement();
    gesture.current = undefined;
    setRangePending(false);
  }
  useEffect(() => {
    if (!sheets.length || studio || library || busy || rangePending) return;
    function keydown(e: KeyboardEvent) {
      if (
        (e.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true],[role=dialog],[role=listbox]",
        )
      )
        return;
      const cmd = e.metaKey || e.ctrlKey;
      if (cmd && e.key.toLowerCase() === "z") {
        e.preventDefault();
        travel(!e.shiftKey);
        return;
      }
      if (e.key === "Escape") {
        select();
        return;
      }
      if (!selected || selected.hidden || selected.locked) return;
      if (cmd && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicate();
        return;
      }
      if (e.key === "Delete") {
        remove();
        return;
      }
      if (
        !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key) ||
        !selected.targets.has(sheets[current].page)
      )
        return;
      e.preventDefault();
      const k = e.shiftKey ? 0.02 : 0.002;
      patch({
        x: Math.max(
          0,
          Math.min(
            1,
            selected.style.x +
              (e.key === "ArrowRight" ? k : e.key === "ArrowLeft" ? -k : 0),
          ),
        ),
        y: Math.max(
          0,
          Math.min(
            1,
            selected.style.y +
              (e.key === "ArrowDown" ? k : e.key === "ArrowUp" ? -k : 0),
          ),
        ),
      });
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  return {
    scene,
    local,
    setLocal,
    initialAsset,
    rangeResetKey,
    placementWidth,
    selected,
    select,
    pending,
    placeAt,
    cancelPlacement,
    navigate,
    repeat,
    setRepeat,
    initialFile,
    setInitialFile,
    rangePending,
    setRangePending,
    refreshKey,
    dragAsset,
    closeLibrary,
    closeStudio,
    allowDiscardRange,
    tab,
    setTab,
    panel,
    setPanel,
    studio,
    openStudio,
    library,
    openLibrary,
    setReplace,
    create,
    useAsset,
    canUndo: !!past.length,
    canRedo: !!future.length,
    travel,
    update,
    patch,
    duplicate,
    remove,
    order,
    changeFiles,
  };
}

import type { LoadedDocument, RawPage } from "./readers";
import type { PageGeometry } from "./scan";

export type Kind = "signature" | "stamp" | "image" | "template";
export type Stroke = {
  color: string;
  width: number;
  points: [number, number, number][];
};
export type Graphic = {
  png: string;
  width: number;
  height: number;
  strokes?: Stroke[];
};
export type Asset = {
  cloudId?: number;
  kind: Kind;
  name: string;
  graphic?: Graphic;
  template?: Watermark;
  tags?: string;
  favorite?: boolean;
};
export const ranges = {
  current: "当前页",
  first: "首页",
  last: "末页",
  all: "全部页面",
  odd: "奇数页",
  even: "偶数页",
  file: "当前文件",
  ends: "每份文件末页",
  custom: "自定义页码",
};
export const stages = {
  scan: "随文档扫描",
  color: "保留素材颜色",
  after: "扫描后叠加",
};
export const fonts = {
  sans: "系统黑体",
  serif: "宋体",
  kai: "楷体",
  mono: "等宽",
};
export type Watermark = {
  text: string;
  custom: string;
  color: string;
  font: keyof typeof fonts;
  pt: number;
  leading: number;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  pattern: "tile" | "single" | "count";
  count: number;
  stagger: boolean;
  gapX: number;
  gapY: number;
  stage: keyof typeof stages;
  x: number;
  y: number;
  width: number;
  opacity: number;
  angle: number;
  scope: keyof typeof ranges;
  range: string;
};
export type Sheet = {
  page: RawPage;
  file: LoadedDocument;
  index: number;
  fileIndex: number;
  last: boolean;
};
// Targets use object identity, not mutable page numbers. Never silently stamp newly appended files.
export type Layer = {
  id: number;
  asset: Asset;
  style: Watermark;
  targets: ReadonlySet<RawPage>;
  locked: boolean;
  hidden: boolean;
};
export type Scene = {
  layers: Layer[];
  sheets: Sheet[];
  username: string;
  now: Date;
};
export const defaults: Watermark = {
  text: "仅供内部使用",
  custom: "",
  color: "#52525b",
  font: "sans",
  pt: 20,
  leading: 1.3,
  bold: false,
  italic: false,
  align: "center",
  pattern: "tile",
  count: 4,
  stagger: true,
  gapX: 35,
  gapY: 42,
  stage: "after",
  x: 0.5,
  y: 0.5,
  width: 32,
  opacity: 15,
  angle: -30,
  scope: "all",
  range: "",
};
export const presets: Record<string, Partial<Watermark>> = {
  内部资料: { text: "内部资料" },
  机密文件: { text: "机密文件", color: "#b91c1c", bold: true },
  草稿: { text: "草稿", pt: 88, pattern: "single" },
  仅供审核: { text: "仅供审核\n{日期}" },
  禁止外传: { text: "禁止外传", gapX: 10, gapY: 16 },
  证件用途: { text: "仅供{自定义内容}使用\n{日期}" },
  页码标识: {
    text: "第 {页码} / {总页数} 页",
    pattern: "single",
    pt: 11,
    angle: 0,
    y: 0.96,
    opacity: 85,
  },
};
export const variables = [
  "日期",
  "时间",
  "页码",
  "总页数",
  "文件名",
  "文件序号",
  "用户名",
  "自定义内容",
];
export function expandText(style: Watermark, scene: Scene, sheet: Sheet) {
  const d = scene.now;
  const two = (n: number) => String(n).padStart(2, "0");
  const values = [
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
    `${two(d.getHours())}:${two(d.getMinutes())}`,
    sheet.index + 1,
    scene.sheets.length,
    sheet.file.name.replace(/\.[^.]+$/, ""),
    two(sheet.fileIndex + 1),
    scene.username,
    style.custom,
  ];
  return style.text.replace(/\{([^{}]+)\}/g, (token, key: string) =>
    String(values[variables.indexOf(key)] ?? token),
  );
}

export function targetsFor(
  style: Watermark,
  sheets: Sheet[],
  current: number,
): Set<RawPage> {
  const result = new Set<RawPage>();
  if (style.scope === "custom") {
    for (const part of style.range.split(/[,，]/)) {
      const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
      if (!m) return new Set();
      const start = Number(m[1]),
        end = Number(m[2] ?? m[1]);
      if (start < 1 || end < start || end > sheets.length) return new Set();
      for (let i = start; i <= end; i++) result.add(sheets[i - 1].page);
    }
    return result;
  }
  for (const s of sheets) {
    const applies = {
      current: s.index === current,
      first: s.index === 0,
      last: s.index === sheets.length - 1,
      all: true,
      odd: s.index % 2 === 0,
      even: s.index % 2 === 1,
      file: s.file === sheets[current]?.file,
      ends: s.last,
    };
    if (applies[style.scope]) result.add(s.page);
  }
  return result;
}
export function pageList(l: Layer, sheets: Sheet[]) {
  const parts: string[] = [];
  for (let i = 0; i < sheets.length; i++) {
    if (!l.targets.has(sheets[i].page)) continue;
    const start = i;
    while (i + 1 < sheets.length && l.targets.has(sheets[i + 1].page)) i++;
    parts.push(start === i ? `${i + 1}` : `${start + 1}-${i + 1}`);
  }
  return parts.join(",");
}

export function styleFor(asset: Asset): Watermark {
  if (asset.kind === "template") return { ...defaults, ...asset.template };
  const sign = asset.kind === "signature",
    logo = asset.kind === "image";
  return {
    ...defaults,
    text: "",
    width: sign ? 45 : logo ? 30 : 40,
    pattern: "single",
    angle: 0,
    x: logo ? 0.85 : 0.5,
    y: logo ? 0.88 : 0.5,
    opacity: logo ? 45 : 100,
    stage: sign ? "scan" : logo ? "after" : "color",
    scope: logo ? "all" : "current",
  };
}

// Content anchors follow scan rotation and fit; overlay anchors use the final sheet. Width remains physical.
export function frame(geo: PageGeometry, stage: Watermark["stage"]) {
  const paper = stage === "after";
  return {
    w: paper ? geo.outW : geo.contentW * geo.fitScale,
    h: paper ? geo.outH : geo.contentH * geo.fitScale,
    angle: paper ? 0 : geo.angleRad,
  };
}
export function anchorAt(
  geo: PageGeometry,
  stage: Watermark["stage"],
  px: number,
  py: number,
) {
  const { w, h, angle } = frame(geo, stage);
  const dx = px - geo.outW / 2,
    dy = py - geo.outH / 2;
  return {
    x: Math.max(
      0,
      Math.min(1, 0.5 + (dx * Math.cos(angle) + dy * Math.sin(angle)) / w),
    ),
    y: Math.max(
      0,
      Math.min(1, 0.5 + (dy * Math.cos(angle) - dx * Math.sin(angle)) / h),
    ),
  };
}
export type Box = {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
};
export type Mark<T> = {
  image: T;
  stage: Watermark["stage"];
  opacity: number;
  boxes: Box[];
};
export function positions(
  layer: Layer,
  geo: PageGeometry,
  width: number,
  height: number,
  dpi: number,
) {
  const s = layer.style,
    f = frame(geo, s.stage);
  const boxes: Box[] = [];
  const angle = f.angle + (s.angle * Math.PI) / 180;
  function place(dx: number, dy: number) {
    const x = geo.outW / 2 + dx * Math.cos(f.angle) - dy * Math.sin(f.angle);
    const y = geo.outH / 2 + dx * Math.sin(f.angle) + dy * Math.cos(f.angle);
    boxes.push({ id: layer.id, x, y, w: width, h: height, angle });
  }
  const ox = (s.x - 0.5) * f.w,
    oy = (s.y - 0.5) * f.h;
  if (s.pattern === "tile") {
    const a = (s.angle * Math.PI) / 180;
    const bw = width * Math.abs(Math.cos(a)) + height * Math.abs(Math.sin(a));
    const bh = height * Math.abs(Math.cos(a)) + width * Math.abs(Math.sin(a));
    const dx = bw + (s.gapX * dpi) / 25.4,
      dy = bh + (s.gapY * dpi) / 25.4;
    const nx = Math.ceil(f.w / dx) + 1,
      ny = Math.ceil(f.h / dy) + 1;
    if (nx * ny > 12000) throw new Error("水印过密，请增大间距");
    for (let j = -ny; j <= ny; j++) {
      const y = oy + j * dy;
      if (Math.abs(y) > (f.h + bh) / 2) continue;
      for (let i = -nx; i <= nx; i++) {
        const x = ox + (i + (s.stagger && j % 2 !== 0 ? 0.5 : 0)) * dx;
        if (Math.abs(x) <= (f.w + bw) / 2) place(x, y);
      }
    }
  } else if (s.pattern === "count") {
    const cols = Math.min(s.count, Math.ceil(Math.sqrt((s.count * f.w) / f.h))),
      rows = Math.ceil(s.count / cols);
    for (let i = 0; i < s.count; i++)
      place(
        ox + (((i % cols) + 0.5) / cols - 0.5) * f.w,
        oy + ((Math.floor(i / cols) + 0.5) / rows - 0.5) * f.h,
      );
  } else place(ox, oy);
  return boxes;
}

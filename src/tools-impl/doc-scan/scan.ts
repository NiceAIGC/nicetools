export type ScanMode = "color" | "gray" | "bw";
export type PaperKey = "auto" | "a3" | "a4" | "a5" | "b5" | "letter" | "legal";

export interface ScanSettings {
  mode: ScanMode;
  border: boolean;
  rotate: number;
  rotateVariance: number;
  brightness: number;
  contrast: number;
  yellowish: number;
  blur: number;
  noise: number;
  dpi: number;
  paper: PaperKey;
}

export const SCAN_PRESETS: Record<string, ScanSettings> = {
  soft: {
    mode: "color",
    border: true,
    rotate: 0.6,
    rotateVariance: 0.3,
    brightness: 1.02,
    contrast: 1.02,
    yellowish: 0.05,
    blur: 0.35,
    noise: 0.05,
    dpi: 150,
    paper: "auto",
  },
  standard: {
    mode: "gray",
    border: true,
    rotate: 1,
    rotateVariance: 0.5,
    brightness: 1.05,
    contrast: 1.15,
    yellowish: 0.12,
    blur: 0.55,
    noise: 0.12,
    dpi: 150,
    paper: "auto",
  },
  vintage: {
    mode: "color",
    border: true,
    rotate: 1.2,
    rotateVariance: 0.6,
    brightness: 1.08,
    contrast: 1.08,
    yellowish: 0.3,
    blur: 0.7,
    noise: 0.16,
    dpi: 150,
    paper: "auto",
  },
  copy: {
    mode: "bw",
    border: true,
    rotate: 0.8,
    rotateVariance: 0.4,
    brightness: 1.1,
    contrast: 1.35,
    yellowish: 0,
    blur: 0.45,
    noise: 0.2,
    dpi: 150,
    paper: "auto",
  },
};

export interface PaperOption {
  key: PaperKey;
  label: string;
  /** 输出纸张宽高（毫米，纵向）；auto 表示保持原页面尺寸。 */
  mm?: [number, number];
}

/** 固定纸型：真实扫描仪总是输出统一纸型，auto 才保留每页原尺寸。 */
export const PAPER_OPTIONS: readonly PaperOption[] = [
  { key: "auto", label: "自动 · 保持原尺寸" },
  { key: "a3", label: "A3 · 297 × 420 mm", mm: [297, 420] },
  { key: "a4", label: "A4 · 210 × 297 mm", mm: [210, 297] },
  { key: "a5", label: "A5 · 148 × 210 mm", mm: [148, 210] },
  { key: "b5", label: "B5 · 176 × 250 mm", mm: [176, 250] },
  { key: "letter", label: "Letter · 216 × 279 mm", mm: [215.9, 279.4] },
  { key: "legal", label: "Legal · 216 × 356 mm", mm: [215.9, 355.6] },
];

export type OutputFormat = "pdf" | "png-zip" | "jpeg-zip";

export interface PdfMetaInput {
  title: string;
  author: string;
  subject: string;
  keywords: string;
}

export interface OutputSettings {
  format: OutputFormat;
  /** 追加到原文件名末尾，空字符串表示沿用原文件名。 */
  suffix: string;
  /** PDF 输出时把原文字层叠回输出，生成后仍可搜索复制。 */
  keepText: boolean;
  meta: PdfMetaInput;
}

export interface SavedScanSettings {
  settings: ScanSettings;
  presetKey: string;
  output: OutputSettings;
}

const SETTINGS_STORAGE_KEY = "nicetools.doc-scan.settings.v2";

const VALID_MODES: Record<ScanMode, true> = { color: true, gray: true, bw: true };
const VALID_PAPERS: Record<PaperKey, true> = {
  auto: true,
  a3: true,
  a4: true,
  a5: true,
  b5: true,
  letter: true,
  legal: true,
};
const VALID_FORMATS: Record<OutputFormat, true> = { pdf: true, "png-zip": true, "jpeg-zip": true };

const NUMBER_BOUNDS: Record<
  "rotate" | "rotateVariance" | "brightness" | "contrast" | "yellowish" | "blur" | "noise" | "dpi",
  [number, number]
> = {
  rotate: [0, 3],
  rotateVariance: [0, 1],
  brightness: [0.8, 1.25],
  contrast: [0.8, 1.6],
  yellowish: [0, 0.5],
  blur: [0, 1.5],
  noise: [0, 0.5],
  dpi: [72, 300],
};

function clamp(value: unknown, fallback: number, [min, max]: [number, number]): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(max, Math.max(min, numeric)) : fallback;
}

/** 校验浏览器保存的方案：字段缺失或越界时回退默认值，绝不把坏数据带进渲染。 */
function normalizeSettings(raw: unknown): ScanSettings {
  const fallback = SCAN_PRESETS.standard;
  if (typeof raw !== "object" || raw === null) return { ...fallback };
  const value = raw as Record<string, unknown>;
  const mode =
    typeof value.mode === "string" && value.mode in VALID_MODES
      ? (value.mode as ScanMode)
      : fallback.mode;
  const paper =
    typeof value.paper === "string" && value.paper in VALID_PAPERS
      ? (value.paper as PaperKey)
      : fallback.paper;
  return {
    mode,
    border: value.border !== false,
    rotate: clamp(value.rotate, fallback.rotate, NUMBER_BOUNDS.rotate),
    rotateVariance: clamp(value.rotateVariance, fallback.rotateVariance, NUMBER_BOUNDS.rotateVariance),
    brightness: clamp(value.brightness, fallback.brightness, NUMBER_BOUNDS.brightness),
    contrast: clamp(value.contrast, fallback.contrast, NUMBER_BOUNDS.contrast),
    yellowish: clamp(value.yellowish, fallback.yellowish, NUMBER_BOUNDS.yellowish),
    blur: clamp(value.blur, fallback.blur, NUMBER_BOUNDS.blur),
    noise: clamp(value.noise, fallback.noise, NUMBER_BOUNDS.noise),
    dpi: clamp(Math.round(Number(value.dpi) / 6) * 6 || fallback.dpi, fallback.dpi, NUMBER_BOUNDS.dpi),
    paper,
  };
}

function normalizeMeta(raw: unknown): PdfMetaInput {
  const fallback: PdfMetaInput = { title: "", author: "", subject: "", keywords: "" };
  if (typeof raw !== "object" || raw === null) return fallback;
  const value = raw as Record<string, unknown>;
  const text = (key: keyof PdfMetaInput): string =>
    typeof value[key] === "string" ? (value[key] as string).slice(0, 120) : "";
  return { title: text("title"), author: text("author"), subject: text("subject"), keywords: text("keywords") };
}

function normalizeOutput(raw: unknown): OutputSettings {
  const fallback: OutputSettings = {
    format: "pdf",
    suffix: "-扫描件",
    keepText: true,
    meta: normalizeMeta(null),
  };
  if (typeof raw !== "object" || raw === null) return fallback;
  const value = raw as Record<string, unknown>;
  const format =
    typeof value.format === "string" && value.format in VALID_FORMATS
      ? (value.format as OutputFormat)
      : fallback.format;
  const suffix = typeof value.suffix === "string" ? value.suffix.slice(0, 40) : fallback.suffix;
  return {
    format,
    suffix: suffix.startsWith(".") ? suffix.slice(1) : suffix,
    keepText: value.keepText !== false,
    meta: normalizeMeta(value.meta),
  };
}

/** 读取上次保存的扫描方案，下次访问直接作为默认值。 */
export function loadSavedSettings(): SavedScanSettings {
  const fallback: SavedScanSettings = {
    settings: SCAN_PRESETS.standard,
    presetKey: "standard",
    output: normalizeOutput(null),
  };
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SavedScanSettings> | null;
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const presetKey =
      typeof parsed.presetKey === "string" && (parsed.presetKey in SCAN_PRESETS || parsed.presetKey === "custom")
        ? parsed.presetKey
        : fallback.presetKey;
    return {
      settings: normalizeSettings(parsed.settings),
      presetKey,
      output: normalizeOutput(parsed.output),
    };
  } catch {
    return fallback;
  }
}

export function saveSettings(value: SavedScanSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // 隐私模式或存储不可用时，本次会话仍可正常调整。
  }
}

/** 预览与导出共用同一旋转抖动，保证所见即所得。 */
function rotationJitter(pageIndex: number, variance: number): number {
  const wave = Math.sin((pageIndex + 1) * 12.9898) * 43758.5453;
  return ((wave - Math.floor(wave)) * 2 - 1) * variance;
}

/** 仿射矩阵 [a, b, c, d, e, f]：点映射为 (a*x + c*y + e, b*x + d*y + f)。 */
type Mat = readonly [number, number, number, number, number, number];

const matAffine = (e: number, f: number): Mat => [1, 0, 0, 1, e, f];
const matScale = (s: number): Mat => [s, 0, 0, s, 0, 0];
const matRotate = (a: number): Mat => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];

/** mul(m1, m2) 表示先应用 m2 再应用 m1。 */
function mul(m1: Mat, m2: Mat): Mat {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export interface GeometryInput {
  widthPt: number;
  heightPt: number;
  /** 源页面用户空间（原点左下、单位磅）映射到缩放 1 画布空间（原点左上）的矩阵，含页面旋转。 */
  baseTransform?: readonly number[];
}

export interface PageTextItemLike {
  str: string;
  /** em 文本空间 → 源页面用户空间的矩阵，同 pdf.js textContent 的 item.transform。 */
  transform: readonly number[];
}

export interface PageGeometry {
  /** 源内容画布像素尺寸。 */
  contentW: number;
  contentH: number;
  /** 输出画布像素尺寸（含纸型换算）。 */
  outW: number;
  outH: number;
  /** 输出 PDF 页面尺寸（磅）。 */
  outPtW: number;
  outPtH: number;
  angleRad: number;
  /** 旋转后的内容整体缩放进输出画布，模拟真实扫描仪的轻微留边。 */
  fitScale: number;
  /** 把一条文字映射为输出 PDF 页面文字矩阵（Tm）；无文字层时为 null。 */
  textMatrix: ((item: PageTextItemLike) => number[]) | null;
}

/**
 * 计算一页的输出几何：纸型换算、旋转（含每页随机抖动）、等比适配。
 * 预览、导出、文字层定位共用此函数，保证所见即所得。
 */
export function computePageGeometry(
  input: GeometryInput,
  settings: ScanSettings,
  pageIndex: number,
): PageGeometry {
  const dpi = settings.dpi;
  const k = dpi / 72;
  const contentW = Math.max(1, Math.round(input.widthPt * k));
  const contentH = Math.max(1, Math.round(input.heightPt * k));
  const angleRad = ((settings.rotate + rotationJitter(pageIndex, settings.rotateVariance)) * Math.PI) / 180;

  const cos = Math.abs(Math.cos(angleRad));
  const sin = Math.abs(Math.sin(angleRad));
  const rotatedW = contentW * cos + contentH * sin;
  const rotatedH = contentW * sin + contentH * cos;

  const mm = PAPER_OPTIONS.find((option) => option.key === settings.paper)?.mm;
  let outW: number;
  let outH: number;
  if (mm) {
    let [paperW, paperH] = mm;
    if (contentW > contentH && paperW < paperH) {
      // 横向内容自动转正纸张，避免上下留出大片白边。
      [paperW, paperH] = [paperH, paperW];
    }
    outW = Math.max(1, Math.round((paperW / 25.4) * dpi));
    outH = Math.max(1, Math.round((paperH / 25.4) * dpi));
  } else {
    outW = contentW;
    outH = contentH;
  }

  const fitScale = Math.min(outW / rotatedW, outH / rotatedH);
  const s3 = 72 / dpi;
  const outPtW = outW * s3;
  const outPtH = outH * s3;

  const base = input.baseTransform;
  let textMatrix: PageGeometry["textMatrix"] = null;
  if (base && base.length === 6) {
    // 文字链：em 空间 → 源用户空间 → 内容像素（含旋转翻页） → 旋转适配 → 输出页面磅（y 向上）。
    const mBase = base as Mat;
    const mContentPx = mul(matScale(k), mBase);
    const mGeo = mul(
      matAffine(outW / 2, outH / 2),
      mul(matScale(fitScale), mul(matRotate(angleRad), matAffine(-contentW / 2, -contentH / 2))),
    );
    const mOutputPt: Mat = [s3, 0, 0, -s3, 0, outH * s3];
    textMatrix = (item) => mul(mOutputPt, mul(mGeo, mul(mContentPx, item.transform as Mat))).map(Number);
  }

  return {
    contentW,
    contentH,
    outW,
    outH,
    outPtW,
    outPtH,
    angleRad,
    fitScale,
    textMatrix,
  };
}

export interface PdfTextOp {
  str: string;
  /** 输出页面文字矩阵（Tm 六元组）。 */
  matrix: readonly number[];
}

export interface PdfPageSpec {
  jpeg: Uint8Array;
  pixelWidth: number;
  pixelHeight: number;
  pageWidthPt: number;
  pageHeightPt: number;
  /** 不可见文字层：生成后可搜索、可复制。 */
  text?: readonly PdfTextOp[];
}

export interface PdfMeta {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

type PdfBody = string | Uint8Array;

function utf16be(ch: string): string {
  const code = ch.codePointAt(0) ?? 0;
  if (code > 0xffff) {
    const shifted = code - 0x10000;
    const high = 0xd800 + (shifted >> 10);
    const low = 0xdc00 + (shifted & 0x3ff);
    return (
      high.toString(16).padStart(4, "0") + low.toString(16).padStart(4, "0")
    );
  }
  return code.toString(16).padStart(4, "0");
}

/** PDF 十六进制字符串（UTF-16BE 带 BOM），任意 Unicode 元数据安全。 */
function pdfHexString(text: string): string {
  let hex = "";
  for (const ch of text) hex += utf16be(ch);
  return `<FEFF${hex}>`;
}

function creationDate(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `D:${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

function toUnicodeCMap(codeMap: Map<string, number>): string {
  const lines = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <ffff>",
    "endcodespacerange",
  ];
  const entries = [...codeMap];
  for (let start = 0; start < entries.length; start += 100) {
    const block = entries.slice(start, start + 100);
    lines.push(`${block.length} beginbfchar`);
    for (const [ch, code] of block) {
      lines.push(`<${code.toString(16).padStart(4, "0")}> <${utf16be(ch)}>`);
    }
    lines.push("endbfchar");
  }
  lines.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
  return lines.join("\n");
}

/** 极简 PDF 写入器：每页一张 DCTDecode JPEG，可选 /Info 元数据与不可见文字层。 */
export function buildPdf(pages: PdfPageSpec[], meta: PdfMeta = {}): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();

  // 跨页共享文字编码表：字符 → Identity-H 两字节编码。
  const codeMap = new Map<string, number>();
  let nextCode = 1;
  for (const page of pages) {
    for (const op of page.text ?? []) {
      for (const ch of op.str) {
        if (!codeMap.has(ch) && nextCode <= 0xffff) codeMap.set(ch, nextCode++);
      }
    }
  }
  const hasText = codeMap.size > 0;

  const bodies: PdfBody[] = [];
  const add = (body: PdfBody): number => {
    bodies.push(body);
    return bodies.length;
  };

  const pageIds = pages.map((_, index) => 4 + index * 3);
  const fontId = 4 + pages.length * 3;
  const cmapId = fontId + 1;

  add(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  const kids = pageIds.map((id) => `${id} 0 R`).join(" ");
  add(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);

  const infoPairs = [
    "/Producer (nicetools doc-scan)",
    `/CreationDate (${creationDate()})`,
  ];
  if (meta.title?.trim()) infoPairs.push(`/Title ${pdfHexString(meta.title.trim())}`);
  if (meta.author?.trim()) infoPairs.push(`/Author ${pdfHexString(meta.author.trim())}`);
  if (meta.subject?.trim()) infoPairs.push(`/Subject ${pdfHexString(meta.subject.trim())}`);
  if (meta.keywords?.trim()) infoPairs.push(`/Keywords ${pdfHexString(meta.keywords.trim())}`);
  add(`3 0 obj\n<< ${infoPairs.join(" ")} >>\nendobj\n`);

  pages.forEach((page, index) => {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const fontPart = hasText ? `/Font << /F1 ${fontId} 0 R >> ` : "";
    add(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.pageWidthPt.toFixed(2)} ${page.pageHeightPt.toFixed(2)}] /Resources << ${fontPart}/XObject << /Im${index} ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );

    const ops: string[] = [
      `q ${page.pageWidthPt.toFixed(2)} 0 0 ${page.pageHeightPt.toFixed(2)} 0 0 cm /Im${index} Do Q`,
    ];
    if (page.text?.length) {
      ops.push("BT 3 Tr /F1 1 Tf");
      for (const op of page.text) {
        let hex = "";
        for (const ch of op.str) {
          const code = codeMap.get(ch);
          if (code !== undefined) hex += code.toString(16).padStart(4, "0");
        }
        if (!hex) continue;
        const tm = op.matrix.map((value) => value.toFixed(4)).join(" ");
        ops.push(`${tm} Tm <${hex}> Tj`);
      }
      ops.push("ET");
    }
    const streamData = `${ops.join("\n")}\n`;
    add(
      `${contentId} 0 obj\n<< /Length ${encoder.encode(streamData).length} >>\nstream\n${streamData}endstream\nendobj\n`,
    );

    const header = `${imageId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.pixelWidth} /Height ${page.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`;
    const tail = "\nendstream\nendobj\n";
    const image = new Uint8Array(header.length + page.jpeg.length + tail.length);
    image.set(encoder.encode(header), 0);
    image.set(page.jpeg, header.length);
    image.set(encoder.encode(tail), header.length + page.jpeg.length);
    add(image);
  });

  if (hasText) {
    add(
      `${fontId} 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /Identity-H /DescendantFonts [ << /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 5 >> /DW 1000 >> ] /ToUnicode ${cmapId} 0 R >>\nendobj\n`,
    );
    const cmap = toUnicodeCMap(codeMap);
    add(`${cmapId} 0 obj\n<< /Length ${encoder.encode(cmap).length} >>\nstream\n${cmap}\nendstream\nendobj\n`);
  }

  const chunks: Uint8Array[] = [];
  let length = 0;
  const offsets: number[] = [];
  const push = (chunk: PdfBody) => {
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
    chunks.push(bytes);
    length += bytes.length;
  };

  push("%PDF-1.4\n%");
  push(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3]));
  push("\n");
  bodies.forEach((body) => {
    offsets.push(length);
    push(body);
  });

  const xrefOffset = length;
  const size = offsets.length + 1;
  push(`xref\n0 ${size}\n0000000000 65535 f \n`);
  offsets.forEach((offset) => push(`${String(offset).padStart(10, "0")} 00000 n \n`));
  push(`trailer\n<< /Size ${size} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const pdf = new Uint8Array(length);
  let cursor = 0;
  chunks.forEach((chunk) => {
    pdf.set(chunk, cursor);
    cursor += chunk.length;
  });
  return pdf;
}

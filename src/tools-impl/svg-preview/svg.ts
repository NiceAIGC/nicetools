const SVG_NS = "http://www.w3.org/2000/svg";

export interface ParsedSvg {
  /** 补齐根命名空间后的可预览源码。 */
  source: string;
  /** 解析出的宽高；百分比尺寸且无 viewBox 时为 null，由图片加载后补全。 */
  width: number | null;
  height: number | null;
  viewBox: string | null;
  elements: number;
  scripts: number;
  bytes: number;
}

export type ParseResult =
  | { ok: true; svg: ParsedSvg }
  | { ok: false; error: string };

function hasParserError(doc: Document): boolean {
  return doc.getElementsByTagName("parsererror").length > 0;
}

// 不少手工 SVG 片段省略 xmlns；XML 解析虽能通过，但图片加载需要 SVG 命名空间。
function injectNamespace(source: string): string {
  const masked = source
    .replace(/<!--[\s\S]*?-->/g, (match) => " ".repeat(match.length))
    .replace(/<\?[\s\S]*?\?>/g, (match) => " ".repeat(match.length));
  const match = /<svg(?=[\s/>])/i.exec(masked);
  if (!match) return source;
  const position = match.index + 4;
  return `${source.slice(0, position)} xmlns="${SVG_NS}"${source.slice(position)}`;
}

function parseLength(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const match = /^(\d+(?:\.\d+)?|\.\d+)(px|pt|pc|mm|cm|in)?$/i.exec(trimmed);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const factors: Record<string, number> = {
    px: 1,
    pt: 96 / 72,
    pc: 16,
    mm: 96 / 25.4,
    cm: 96 / 2.54,
    in: 96,
  };
  return amount * (factors[(match[2] ?? "px").toLowerCase()] ?? 1);
}

function parseViewBox(value: string | null): { width: number; height: number } | null {
  if (!value) return null;
  const parts = value.trim().split(/[\s,]+/).map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isFinite(part)) ||
    parts[2] <= 0 ||
    parts[3] <= 0
  ) {
    return null;
  }
  return { width: parts[2], height: parts[3] };
}

export function parseSvgSource(source: string): ParseResult {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, error: "" };

  const parser = new DOMParser();
  let doc = parser.parseFromString(trimmed, "image/svg+xml");
  if (hasParserError(doc)) {
    return {
      ok: false,
      error: "SVG 代码解析失败，请检查标签闭合、属性引号和 XML 格式。",
    };
  }
  let root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg") {
    return { ok: false, error: "根节点必须是 <svg>。" };
  }

  let normalized = trimmed;
  if (!root.namespaceURI) {
    normalized = injectNamespace(trimmed);
    doc = parser.parseFromString(normalized, "image/svg+xml");
    if (hasParserError(doc)) {
      return {
        ok: false,
        error: "SVG 代码解析失败，请检查标签闭合、属性引号和 XML 格式。",
      };
    }
    root = doc.documentElement;
  }
  if (
    !root ||
    root.localName.toLowerCase() !== "svg" ||
    root.namespaceURI !== SVG_NS
  ) {
    return {
      ok: false,
      error: `根节点必须使用 SVG 命名空间（xmlns="${SVG_NS}"）。`,
    };
  }

  const viewBoxRaw = root.getAttribute("viewBox") ?? root.getAttribute("viewbox");
  const viewBox = parseViewBox(viewBoxRaw);
  let width = parseLength(root.getAttribute("width"));
  let height = parseLength(root.getAttribute("height"));
  if (viewBox) {
    if (width === null && height === null) {
      width = viewBox.width;
      height = viewBox.height;
    } else if (width !== null && height === null) {
      height = (width * viewBox.height) / viewBox.width;
    } else if (height !== null && width === null) {
      width = (height * viewBox.width) / viewBox.height;
    }
  }

  const all = Array.from(root.querySelectorAll("*"));
  const scripts = all.filter(
    (element) => element.localName.toLowerCase() === "script",
  ).length;

  return {
    ok: true,
    svg: {
      source: normalized,
      width,
      height,
      viewBox: viewBoxRaw?.trim() || null,
      elements: all.length + 1,
      scripts,
      bytes: new Blob([normalized]).size,
    },
  };
}

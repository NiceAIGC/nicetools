import type { TextContent } from "pdfjs-dist/types/src/display/api";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  PDFWorker,
} from "pdfjs-dist";

export interface PageTextItem {
  str: string;
  /** em 文本空间 → 源页面用户空间的矩阵（pdf.js textContent 的 item.transform，或文本页合成）。 */
  transform: readonly number[];
}

export interface RawPage {
  widthPt: number;
  heightPt: number;
  /** PDF 页初始沿用首页尺寸。计算几何前调用；原位更新，保留图层的页面引用。 */
  prepare?: () => Promise<void>;
  render(widthPx: number, signal?: AbortSignal): Promise<HTMLCanvasElement>;
  /** 源页面用户空间（磅，y 向上）→ 缩放 1 画布空间（y 向下）的矩阵，含页面旋转。 */
  baseTransform?: readonly number[];
  /** 纯文本排版已有文字层；PDF 仅在导出可搜索的 PDF 时读取，不在页面上常驻。 */
  textItems?: readonly PageTextItem[];
  readText?: (signal: AbortSignal) => Promise<PageTextItem[]>;
}

export interface LoadedDocument {
  name: string;
  pages: RawPage[];
  dispose?: () => void;
}

export const SUPPORTED_INPUT_LABEL =
  "PDF、图片、Word(.docx)、TXT/Markdown/CSV/JSON";

const LONG_SIDE_PT = 841.89;
const PAGE_WIDTH_PT = 595.28;
const PAGE_HEIGHT_PT = 841.89;
const TEXT_MARGIN_PT = 54;
const TEXT_FONT_SIZE = 11;
const TEXT_LINE_HEIGHT = 16;
const TEXT_BASELINE_RATIO = 0.8;
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|log|text)$/i;

// 所有打开的 PDF 共用一个显式传入的 worker；关闭单个文件不应销毁其他文件的通信端口。
let pdfWorker: PDFWorker | undefined;
let openPdfs = 0;

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器无法创建画布上下文");
  return ctx;
}

async function capturePageText(page: PDFPageProxy, signal: AbortSignal) {
  signal.throwIfAborted();
  const stream: ReadableStream<TextContent> = page.streamTextContent();
  const reader = stream.getReader();
  const cancel = () => {
    // pdf.js 要求取消原因为 Error，AbortController 的 reason 则可以是任意值。
    void reader.cancel(new Error("取消提取文字")).catch((error) => {
      console.warn("关闭 PDF 文字流失败", error);
    });
  };
  signal.addEventListener("abort", cancel, { once: true });
  const items: PageTextItem[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) return items;
      for (const item of chunk.value.items) {
        if ("str" in item && item.str.trim()) {
          items.push({ str: item.str, transform: item.transform });
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function pdfPage(pdf: PDFDocumentProxy, number: number, first?: RawPage): RawPage {
  let pending: Promise<PDFPageProxy> | undefined;
  function getPage() {
    return (pending ??= pdf.getPage(number).then((page) => {
      const base = page.getViewport({ scale: 1 });
      raw.widthPt = base.width;
      raw.heightPt = base.height;
      raw.baseTransform = base.transform;
      return page;
    }));
  }
  const raw: RawPage = {
    widthPt: first?.widthPt ?? PAGE_WIDTH_PT,
    heightPt: first?.heightPt ?? PAGE_HEIGHT_PT,
    async prepare() {
      await getPage();
    },
    async readText(signal) {
      return capturePageText(await getPage(), signal);
    },
    async render(widthPx, signal) {
      signal?.throwIfAborted();
      const page = await getPage();
      signal?.throwIfAborted();
      const canvas = document.createElement("canvas");
      canvas.width = widthPx;
      canvas.height = Math.max(1, Math.round((widthPx * raw.heightPt) / raw.widthPt));
      const task = page.render({
        canvas,
        viewport: page.getViewport({ scale: widthPx / raw.widthPt }),
      });
      const cancel = () => task.cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        await task.promise;
        signal?.throwIfAborted();
        return canvas;
      } catch (error) {
        canvas.width = 0;
        signal?.throwIfAborted();
        throw error;
      } finally {
        signal?.removeEventListener("abort", cancel);
        page.cleanup();
      }
    },
  };
  return raw;
}

async function loadPdfDocument(file: File, signal?: AbortSignal): Promise<LoadedDocument> {
  // pdf.js 初始化依赖浏览器的 DOMMatrix 和专用 Worker，不能在其他输入路径预先执行。
  const [pdfjs, { default: WorkerPort }, data] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?worker&inline"),
    file.arrayBuffer(),
  ]);
  signal?.throwIfAborted();
  const worker = (pdfWorker ??= pdfjs.PDFWorker.create({ port: new WorkerPort() }));
  openPdfs++;
  let task: PDFDocumentLoadingTask | undefined;
  let closed = false;
  async function dispose() {
    if (closed) return;
    closed = true;
    try {
      await task?.destroy();
    } catch (error) {
      console.warn("关闭 PDF 文档失败", error);
    } finally {
      if (--openPdfs === 0) {
        const port = worker.port;
        worker.destroy();
        port.terminate();
        pdfWorker = undefined;
      }
    }
  }

  const cancelled = Promise.withResolvers<never>();
  const cancel = () => cancelled.reject(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    task = pdfjs.getDocument({ data: new Uint8Array(data), worker });
    const pdf = await Promise.race([task.promise, cancelled.promise]);
    const first = pdfPage(pdf, 1);
    await Promise.race([first.prepare!(), cancelled.promise]);
    signal?.throwIfAborted();
    const pages = [first];
    for (let n = 2; n <= pdf.numPages; n++) pages.push(pdfPage(pdf, n, first));
    return { name: file.name, pages, dispose };
  } catch (error) {
    void dispose();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

async function loadImageDocument(file: File, signal?: AbortSignal): Promise<LoadedDocument> {
  const bitmap = await createImageBitmap(file);
  if (signal?.aborted) {
    bitmap.close();
    signal.throwIfAborted();
  }
  const aspect =
    bitmap.width >= bitmap.height
      ? { widthPt: LONG_SIDE_PT, heightPt: (LONG_SIDE_PT * bitmap.height) / bitmap.width }
      : { widthPt: (LONG_SIDE_PT * bitmap.width) / bitmap.height, heightPt: LONG_SIDE_PT };
  return {
    name: file.name,
    dispose: () => bitmap.close(),
    pages: [
      {
        ...aspect,
        async render(widthPx) {
          const canvas = document.createElement("canvas");
          canvas.width = widthPx;
          canvas.height = Math.max(1, Math.round((widthPx * aspect.heightPt) / aspect.widthPt));
          context2d(canvas).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          return canvas;
        },
      },
    ],
  };
}

function wrapParagraph(
  ctx: CanvasRenderingContext2D,
  paragraph: string,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const char of paragraph.replace(/\t/g, "    ")) {
    const candidate = current + char;
    if (current !== "" && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = char;
    } else {
      current = candidate;
    }
  }
  lines.push(current);
  return lines;
}

function textDocument(name: string, text: string): LoadedDocument {
  const ruler = context2d(document.createElement("canvas"));
  ruler.font = `${TEXT_FONT_SIZE}px sans-serif`;
  const maxWidth = PAGE_WIDTH_PT - TEXT_MARGIN_PT * 2;
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .flatMap((paragraph) => wrapParagraph(ruler, paragraph, maxWidth));
  const linesPerPage = Math.max(
    1,
    Math.floor((PAGE_HEIGHT_PT - TEXT_MARGIN_PT * 2) / TEXT_LINE_HEIGHT),
  );

  const pages: RawPage[] = [];
  for (let start = 0; start < Math.max(lines.length, 1); start += linesPerPage) {
    const slice = lines.slice(start, start + linesPerPage);
    // 文字层与 fillText 排版同源同坐标，输出 PDF 可原样叠回不可见文字。
    const textItems: PageTextItem[] = [];
    slice.forEach((line, index) => {
      if (line.trim().length === 0) return;
      const baselineY =
        PAGE_HEIGHT_PT - TEXT_MARGIN_PT - index * TEXT_LINE_HEIGHT - TEXT_FONT_SIZE * TEXT_BASELINE_RATIO;
      textItems.push({ str: line, transform: [TEXT_FONT_SIZE, 0, 0, TEXT_FONT_SIZE, TEXT_MARGIN_PT, baselineY] });
    });
    pages.push({
      widthPt: PAGE_WIDTH_PT,
      heightPt: PAGE_HEIGHT_PT,
      baseTransform: [1, 0, 0, -1, 0, PAGE_HEIGHT_PT],
      textItems: textItems.length > 0 ? textItems : undefined,
      async render(widthPx) {
        const canvas = document.createElement("canvas");
        canvas.width = widthPx;
        canvas.height = Math.max(1, Math.round((widthPx * PAGE_HEIGHT_PT) / PAGE_WIDTH_PT));
        const ctx = context2d(canvas);
        const scale = widthPx / PAGE_WIDTH_PT;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#111111";
        ctx.font = `${TEXT_FONT_SIZE * scale}px sans-serif`;
        ctx.textBaseline = "top";
        slice.forEach((line, index) => {
          ctx.fillText(
            line,
            TEXT_MARGIN_PT * scale,
            (TEXT_MARGIN_PT + index * TEXT_LINE_HEIGHT) * scale,
          );
        });
        return canvas;
      },
    });
  }
  return { name, pages };
}

async function loadDocxDocument(file: File, signal?: AbortSignal): Promise<LoadedDocument> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(file);
  signal?.throwIfAborted();
  const entry = zip.file("word/document.xml");
  if (!entry) throw new Error("该 Word 文档缺少正文内容");
  const xml = await entry.async("string");
  signal?.throwIfAborted();
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  const paragraphs = Array.from(parsed.getElementsByTagName("w:p")).map((node) =>
    Array.from(node.getElementsByTagName("w:t"))
      .map((part) => part.textContent ?? "")
      .join(""),
  );
  return textDocument(file.name, paragraphs.join("\n"));
}

export async function loadDocument(file: File, signal?: AbortSignal): Promise<LoadedDocument> {
  signal?.throwIfAborted();
  const name = file.name.toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) {
    return loadPdfDocument(file, signal);
  }
  if (file.type.startsWith("image/")) {
    return loadImageDocument(file, signal);
  }
  if (name.endsWith(".docx") || file.type.includes("wordprocessingml")) {
    return loadDocxDocument(file, signal);
  }
  if (TEXT_EXTENSIONS.test(name) || file.type.startsWith("text/")) {
    const text = await file.text();
    signal?.throwIfAborted();
    return textDocument(file.name, text);
  }
  throw new Error(`暂不支持该格式，请使用 ${SUPPORTED_INPUT_LABEL}`);
}

import JSZip from "jszip";
import type { Scene } from "./layers";
import type { RawPage } from "./readers";
import { renderAllPages } from "./render-pool";
import { createPdfWriter, type OutputSettings, type ScanSettings } from "./scan";

type Progress = (percent: number, phase: string) => void;
const RENDER_PERCENT = 90;

/** 下载文件与 ZIP 内图片共用文件名；后缀不能创建子目录。 */
export function outputBaseName(scene: Scene, suffix: string) {
  const { sheets } = scene;
  const first = sheets[0]?.file;
  const stem = sheets.some((sheet) => sheet.file !== first)
    ? "合并文档"
    : (first?.name ?? "文档").replace(/\.[^.]+$/, "");
  return (stem + suffix.trim()).replace(/[\\/]/g, "_");
}

async function packImages(
  images: Uint8Array[],
  base: string,
  extension: "png" | "jpg",
  signal: AbortSignal,
  progress: Progress,
) {
  const phase = "正在打包图片";
  progress(RENDER_PERCENT, phase);
  signal.throwIfAborted();
  const zip = new JSZip();
  images.forEach((image, i) => {
    zip.file(`${base}-${String(i + 1).padStart(2, "0")}.${extension}`, image);
  });
  images.length = 0;

  // generateAsync 无法停止后台打包；改为可暂停的流，直接用分片构造 Blob。
  const stream = zip.generateInternalStream({ type: "uint8array", streamFiles: true });
  const chunks: BlobPart[] = [];
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const cancel = () => {
    stream.pause();
    chunks.length = 0;
    reject(signal.reason);
  };
  let last = RENDER_PERCENT;
  signal.addEventListener("abort", cancel, { once: true });
  try {
    stream
      .on("data", (chunk, { percent }) => {
        if (signal.aborted) {
          stream.pause();
          return;
        }
        chunks.push(chunk as Uint8Array<ArrayBuffer>);
        const value = Math.min(
          99,
          RENDER_PERCENT + Math.floor(((100 - RENDER_PERCENT) * percent) / 100),
        );
        if (value > last) {
          last = value;
          progress(value, phase);
        }
      })
      .on("error", reject)
      .on("end", () => resolve())
      .resume();
    await promise;
    signal.throwIfAborted();
    return new Blob(chunks, { type: "application/zip" });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function exportDocument(
  pages: RawPage[],
  settings: ScanSettings,
  output: OutputSettings,
  scene: Scene,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<Blob> {
  signal.throwIfAborted();
  if (!pages.length) throw new Error("请先选择要导出的文档");
  const pdf = output.format === "pdf" ? createPdfWriter(pages.length, output.meta) : undefined;
  const png = output.format === "png-zip";
  const images: Uint8Array[] = [];
  let done = 0;
  onProgress(0, "正在准备页面");
  await renderAllPages(
    pages,
    settings,
    png ? "image/png" : "image/jpeg",
    pdf ? 0.82 : 0.9,
    scene,
    signal,
    async (index, geo, image, jobSignal) => {
      if (pdf) {
        const page = pages[index];
        const items =
          output.keepText && geo.textMatrix
            ? ((await page.readText?.(jobSignal)) ?? page.textItems)
            : undefined;
        jobSignal.throwIfAborted();
        pdf.addPage(index, geo, image, items);
      } else {
        // 每页就绪后再转字节，避免打包时 JSZip 同时读取所有 Blob。
        const bytes = image instanceof Blob ? new Uint8Array(await image.arrayBuffer()) : image;
        jobSignal.throwIfAborted();
        images[index] = bytes;
      }
      done++;
      onProgress(
        Math.floor((done * RENDER_PERCENT) / pages.length),
        `正在渲染 ${done} / ${pages.length} 页`,
      );
    },
  );
  signal.throwIfAborted();
  let result: Blob;
  if (pdf) {
    onProgress(RENDER_PERCENT, "正在写入 PDF");
    signal.throwIfAborted();
    result = pdf.finish();
  } else {
    result = await packImages(
      images,
      outputBaseName(scene, output.suffix),
      png ? "png" : "jpg",
      signal,
      onProgress,
    );
  }
  signal.throwIfAborted();
  onProgress(100, "导出完成");
  signal.throwIfAborted();
  return result;
}

import { useMemo, useRef, useState } from "react";
import {
  addToast,
  Alert,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Chip,
  Switch,
  Textarea,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import {
  computeDiff,
  diffRowsToText,
  type DiffRow,
  type HighlightPart,
} from "./diff";

type ViewMode = "split" | "inline";

const EXAMPLE_LEFT = `NiceTools 更新记录

1. 支持 SVG 在线预览
2. 云便签默认保留 3 天
3. 旧版导出按钮位于右下角
4. 仅支持图片水印

谢谢使用！`;

const EXAMPLE_RIGHT = `NiceTools 更新记录

1. 支持 SVG 在线预览与下载
2. 云便签默认保留 7 天
3. 导出按钮移至工具栏，支持 PNG
4. 新增文本水印与批量处理
5. 新增 JS 混淆加密

谢谢使用！`;

const MAX_FILE_BYTES = 3 * 1024 * 1024;

function Highlighted({
  parts,
  fallback,
  side,
}: {
  parts?: HighlightPart[];
  fallback: string;
  side: "left" | "right";
}) {
  if (!parts) return <span>{fallback}</span>;
  return (
    <>
      {parts.map((part, index) =>
        part.changed ? (
          <mark
            key={index}
            className={`rounded-sm px-0.5 text-foreground ${
              side === "left" ? "bg-danger-100" : "bg-success-100"
            }`}
          >
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

function SplitView({ rows }: { rows: DiffRow[] }) {
  return (
    <div className="max-h-[640px] overflow-auto rounded-medium border border-default-200">
      <div className="min-w-[720px]">
        <div className="sticky top-0 z-10 grid grid-cols-[3rem_minmax(0,1fr)_3rem_minmax(0,1fr)] border-b border-default-200 bg-default-100 text-xs font-semibold text-default-600">
          <div className="px-2 py-2 text-right">行</div>
          <div className="border-l border-default-200 px-3 py-2">文本 1（原始）</div>
          <div className="border-l border-default-200 px-2 py-2 text-right">行</div>
          <div className="border-l border-default-200 px-3 py-2">文本 2（修改后）</div>
        </div>
        {rows.map((row, index) => {
          const leftChanged = row.type === "delete" || row.type === "modify";
          const rightChanged = row.type === "insert" || row.type === "modify";
          return (
            <div
              key={index}
              className="grid grid-cols-[3rem_minmax(0,1fr)_3rem_minmax(0,1fr)] border-b border-default-100 last:border-b-0"
            >
              <div className="select-none border-r border-default-100 px-2 py-1 text-right font-mono text-xs text-default-400">
                {row.leftNo ?? ""}
              </div>
              <div
                className={`min-h-6 whitespace-pre-wrap break-words border-r border-default-100 px-3 py-1 font-mono text-xs ${
                  leftChanged ? "bg-danger-50/70" : ""
                }`}
              >
                {row.left !== undefined ? (
                  <Highlighted
                    parts={row.type === "modify" ? row.leftParts : undefined}
                    fallback={row.left}
                    side="left"
                  />
                ) : null}
              </div>
              <div className="select-none border-r border-default-100 px-2 py-1 text-right font-mono text-xs text-default-400">
                {row.rightNo ?? ""}
              </div>
              <div
                className={`min-h-6 whitespace-pre-wrap break-words px-3 py-1 font-mono text-xs ${
                  rightChanged ? "bg-success-50/70" : ""
                }`}
              >
                {row.right !== undefined ? (
                  <Highlighted
                    parts={row.type === "modify" ? row.rightParts : undefined}
                    fallback={row.right}
                    side="right"
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function InlineLine({
  sign,
  lineNo,
  kind,
  text,
  parts,
}: {
  sign: string;
  lineNo?: number;
  kind: "equal" | "delete" | "insert";
  text: string;
  parts?: HighlightPart[];
}) {
  const background = kind === "delete" ? "bg-danger-50/70" : kind === "insert" ? "bg-success-50/70" : "";
  const signColor =
    kind === "delete" ? "text-danger" : kind === "insert" ? "text-success" : "text-default-400";
  return (
    <div className={`grid grid-cols-[1.75rem_3rem_minmax(0,1fr)] border-b border-default-100 last:border-b-0 ${background}`}>
      <div className={`select-none py-1 text-center font-mono text-xs font-semibold ${signColor}`}>
        {sign}
      </div>
      <div className="select-none border-l border-default-100 px-2 py-1 text-right font-mono text-xs text-default-400">
        {lineNo ?? ""}
      </div>
      <div className="whitespace-pre-wrap break-words border-l border-default-100 px-3 py-1 font-mono text-xs">
        <Highlighted
          parts={parts}
          fallback={text}
          side={kind === "delete" ? "left" : "right"}
        />
      </div>
    </div>
  );
}

function InlineView({ rows }: { rows: DiffRow[] }) {
  return (
    <div className="max-h-[640px] overflow-auto rounded-medium border border-default-200">
      <div className="min-w-[520px]">
        {rows.map((row, index) => {
          if (row.type === "equal") {
            return (
              <InlineLine
                key={index}
                sign=" "
                lineNo={row.leftNo}
                kind="equal"
                text={row.left ?? ""}
              />
            );
          }
          if (row.type === "delete") {
            return (
              <InlineLine
                key={index}
                sign="−"
                lineNo={row.leftNo}
                kind="delete"
                text={row.left ?? ""}
              />
            );
          }
          if (row.type === "insert") {
            return (
              <InlineLine
                key={index}
                sign="+"
                lineNo={row.rightNo}
                kind="insert"
                text={row.right ?? ""}
              />
            );
          }
          return (
            <div key={index} className="contents">
              <InlineLine
                sign="−"
                lineNo={row.leftNo}
                kind="delete"
                text={row.left ?? ""}
                parts={row.leftParts}
              />
              <InlineLine
                sign="+"
                lineNo={row.rightNo}
                kind="insert"
                text={row.right ?? ""}
                parts={row.rightParts}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function TextDiff() {
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [ignoreCase, setIgnoreCase] = useState(false);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const leftFileRef = useRef<HTMLInputElement | null>(null);
  const rightFileRef = useRef<HTMLInputElement | null>(null);

  const result = useMemo(
    () => computeDiff(left, right, { ignoreCase, ignoreWhitespace }),
    [left, right, ignoreCase, ignoreWhitespace],
  );
  const hasContent = left.length > 0 || right.length > 0;
  const modifiedCount = result.rows.filter((row) => row.type === "modify").length;

  async function loadFile(file: File, side: "left" | "right") {
    if (file.size > MAX_FILE_BYTES) {
      addToast({ title: "文本文件不能超过 3 MiB", color: "danger" });
      return;
    }
    try {
      const text = await file.text();
      if (side === "left") setLeft(text);
      else setRight(text);
    } catch {
      addToast({ title: "读取文件失败，请重试", color: "danger" });
    }
  }

  function fillExample() {
    setLeft(EXAMPLE_LEFT);
    setRight(EXAMPLE_RIGHT);
    setIgnoreCase(false);
    setIgnoreWhitespace(false);
  }

  function clearAll() {
    setLeft("");
    setRight("");
  }

  function swapSides() {
    const nextLeft = right;
    setRight(left);
    setLeft(nextLeft);
  }

  async function copyDiff() {
    const copied = await copyText(diffRowsToText(result.rows));
    addToast({
      title: copied ? "差异文本已复制" : "复制失败，请手动选择文本",
      color: copied ? "success" : "danger",
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
        <input
          ref={leftFileRef}
          type="file"
          accept="text/plain,.txt,.md,.json,.js,.ts,.tsx,.css,.html,.xml,.yaml,.yml,.csv,.log"
          className="hidden"
          aria-label="选择文本 1 文件"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void loadFile(file, "left");
          }}
        />
        <input
          ref={rightFileRef}
          type="file"
          accept="text/plain,.txt,.md,.json,.js,.ts,.tsx,.css,.html,.xml,.yaml,.yml,.csv,.log"
          className="hidden"
          aria-label="选择文本 2 文件"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void loadFile(file, "right");
          }}
        />
        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-foreground">文本 1（原始）</p>
              <p className="mt-0.5 text-xs text-default-500">旧版本或基准文本</p>
            </div>
            <Button size="sm" variant="flat" onPress={() => leftFileRef.current?.click()}>
              上传文本
            </Button>
          </CardHeader>
          <CardBody>
            <Textarea
              aria-label="文本 1"
              placeholder="粘贴原始文本，或上传文本文件"
              value={left}
              onValueChange={setLeft}
              minRows={10}
              maxRows={20}
              variant="bordered"
              classNames={{ input: "font-mono text-xs leading-5" }}
            />
          </CardBody>
        </Card>

        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-foreground">文本 2（修改后）</p>
              <p className="mt-0.5 text-xs text-default-500">新版本或待比较文本</p>
            </div>
            <Button size="sm" variant="flat" onPress={() => rightFileRef.current?.click()}>
              上传文本
            </Button>
          </CardHeader>
          <CardBody>
            <Textarea
              aria-label="文本 2"
              placeholder="粘贴新文本，或上传文本文件"
              value={right}
              onValueChange={setRight}
              minRows={10}
              maxRows={20}
              variant="bordered"
              classNames={{ input: "font-mono text-xs leading-5" }}
            />
          </CardBody>
        </Card>
      </div>

      <Card shadow="sm" className="border border-default-200">
        <CardBody className="flex flex-wrap items-center gap-x-5 gap-y-3 p-4">
          <Switch size="sm" isSelected={ignoreCase} onValueChange={setIgnoreCase}>
            忽略大小写
          </Switch>
          <Switch
            size="sm"
            isSelected={ignoreWhitespace}
            onValueChange={setIgnoreWhitespace}
          >
            忽略空白差异
          </Switch>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="flat" onPress={swapSides}>
              交换左右
            </Button>
            <Button size="sm" variant="flat" onPress={fillExample}>
              查看示例
            </Button>
            <Button
              size="sm"
              variant="light"
              color="danger"
              isDisabled={!hasContent}
              onPress={clearAll}
            >
              清空
            </Button>
          </div>
        </CardBody>
      </Card>

      <Card shadow="sm" className="min-w-0 border border-default-200">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold text-foreground">对比结果</p>
            {hasContent ? (
              <>
                <Chip size="sm" color="success" variant="flat">
                  新增 {result.additions} 行
                </Chip>
                <Chip size="sm" color="danger" variant="flat">
                  删除 {result.deletions} 行
                </Chip>
                <Chip size="sm" variant="flat">
                  未变 {result.unchanged} 行
                </Chip>
                {modifiedCount > 0 ? (
                  <Chip size="sm" color="warning" variant="flat">
                    修改 {modifiedCount} 行
                  </Chip>
                ) : null}
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-1 rounded-medium bg-default-100 p-1">
            <Button
              size="sm"
              radius="sm"
              variant={viewMode === "split" ? "solid" : "light"}
              color={viewMode === "split" ? "primary" : "default"}
              aria-pressed={viewMode === "split"}
              onPress={() => setViewMode("split")}
            >
              左右并排
            </Button>
            <Button
              size="sm"
              radius="sm"
              variant={viewMode === "inline" ? "solid" : "light"}
              color={viewMode === "inline" ? "primary" : "default"}
              aria-pressed={viewMode === "inline"}
              onPress={() => setViewMode("inline")}
            >
              行内对比
            </Button>
          </div>
        </CardHeader>
        <CardBody className="gap-3">
          {!hasContent ? (
            <Alert color="default" variant="flat" title="等待输入对比文本">
              在上方填写或上传两份文本后自动生成差异；支持按行差异高亮、行内词级高亮与忽略选项。
            </Alert>
          ) : (
            <>
              {result.identical ? (
                <Alert color="success" variant="flat" title="两段文本一致">
                  当前对比选项下没有发现差异。
                </Alert>
              ) : null}
              {viewMode === "split" ? (
                <SplitView rows={result.rows} />
              ) : (
                <InlineView rows={result.rows} />
              )}
            </>
          )}
        </CardBody>
        <CardFooter className="flex flex-wrap items-center justify-between gap-3 border-t border-default-100 px-6 py-3">
          <span className="text-xs text-default-400">
            差异按行匹配并对修改行做词/字符级高亮；所有比较均在浏览器本地完成。
          </span>
          <Button
            size="sm"
            color="primary"
            variant="flat"
            isDisabled={!hasContent || result.identical}
            onPress={() => void copyDiff()}
          >
            复制差异文本
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

import { useMemo, useState } from "react";
import {
  Accordion,
  AccordionItem,
  addToast,
  Alert,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Chip,
  Code,
  Kbd,
  Switch,
  Textarea,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import { extractJsonValues, type ExtractedValue, type ExtractionResult } from "./extract";

const exampleSource = `{"user":{"name":"张三","contacts":[{"type":"email","value":"zhang@example.com"},{"type":"phone","value":"13800138000"}]},"items":[{"title":"键盘","price":299},{"title":"鼠标","price":99}]}
{"user":{"name":"李四","contacts":[{"type":"email","value":"li@example.com"}]},"items":[{"title":"显示器","price":1299}]}`;
const examplePaths = `$.user.name
$.items[*].title
..price`;

function jsonValue(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

function describeValue(value: unknown): string {
  if (Array.isArray(value)) return `数组 · ${value.length} 项`;
  if (value === null) return "null";
  if (typeof value === "object") return `对象 · ${Object.keys(value).length} 个键`;
  return typeof value;
}

function outputFor(result: ExtractionResult, jsonMode: boolean): string {
  if (!jsonMode) return result.output;
  const byLine = new Map(result.values.map((entry) => [entry.line, jsonValue(entry.value)]));
  return Array.from({ length: result.total }, (_, index) => byLine.get(index + 1) ?? "").join("\n");
}

function ValuePreview({ entry, jsonMode }: { entry: ExtractedValue; jsonMode: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const text = jsonMode ? jsonValue(entry.value) : entry.display;
  const shortened = text.length > 260 && !expanded;
  const shown = shortened ? `${text.slice(0, 260)}…` : text;

  async function copyOne() {
    const copied = await copyText(text);
    addToast({ title: copied ? `第 ${entry.line} 行已复制` : "复制失败，请手动选择文本", color: copied ? "success" : "danger" });
  }

  return (
    <div className="rounded-medium border border-default-200 bg-default-50 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-default-500">
        <span>第 {entry.line} 行 · {describeValue(entry.value)}</span>
        <div className="flex gap-1">
          {text.length > 260 && <Button size="sm" variant="light" onPress={() => setExpanded((value) => !value)}>{expanded ? "收起" : "展开"}</Button>}
          <Button size="sm" variant="flat" onPress={copyOne}>复制</Button>
        </div>
      </div>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-foreground">{shown}</pre>
    </div>
  );
}

export default function JsonValueExtractor() {
  const [source, setSource] = useState("");
  const [paths, setPaths] = useState("");
  const [jsonMode, setJsonMode] = useState(false);

  const results = useMemo(
    () => (source.trim() && paths.trim() ? extractJsonValues(source, paths) : []),
    [source, paths],
  );
  const totalErrors = results.reduce((total, result) => total + result.errors.length, 0);
  const totalSuccess = results.reduce((total, result) => total + result.success, 0);
  const status = !source.trim()
    ? "等待输入"
    : !paths.trim()
      ? "请输入提取路径"
      : totalErrors
        ? `已提取，${totalErrors} 处未匹配`
        : "实时提取完成";

  async function copyAll() {
    const content = results.map((result) => `# ${result.path}\n${outputFor(result, jsonMode)}`).join("\n\n");
    const copied = await copyText(content);
    addToast({ title: copied ? "全部结果已复制" : "复制失败，请手动选择文本", color: copied ? "success" : "danger" });
  }

  function fillExample() {
    setSource(exampleSource);
    setPaths(examplePaths);
  }

  function clear() {
    setSource("");
    setPaths("");
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-foreground">JSON 与提取路径</p>
              <p className="text-xs text-default-500">每行一个 JSON；修改后立即更新结果</p>
            </div>
            <Chip color={totalErrors ? "danger" : results.length ? "success" : "default"} variant="flat" size="sm" aria-live="polite">{status}</Chip>
          </CardHeader>
          <CardBody className="gap-5">
            <Textarea
              label="JSON 文本"
              labelPlacement="outside"
              placeholder={exampleSource}
              value={source}
              onValueChange={setSource}
              minRows={12}
              maxRows={28}
              variant="bordered"
              classNames={{ input: "font-mono text-sm" }}
            />
            <Textarea
              label="提取路径"
              labelPlacement="outside"
              placeholder={examplePaths}
              description="可输入多个路径（换行或逗号分隔），支持 $.a.b[0]、[*] / [] 与 ..key"
              value={paths}
              onValueChange={setPaths}
              minRows={4}
              variant="bordered"
              classNames={{ input: "font-mono text-sm" }}
            />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" color="primary" variant="flat" onPress={fillExample}>填入示例</Button>
              <Button size="sm" variant="light" onPress={clear}>清空</Button>
            </div>
          </CardBody>
        </Card>

        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-foreground">提取结果</p>
              <p className="text-xs text-default-500">按路径分区展示；数组与对象会显示类型统计</p>
            </div>
            {results.length > 0 && <div className="flex flex-wrap gap-1.5"><Chip size="sm" variant="flat">路径 {results.length}</Chip><Chip size="sm" color="success" variant="flat">命中 {totalSuccess}</Chip><Chip size="sm" color={totalErrors ? "danger" : "default"} variant="flat">问题 {totalErrors}</Chip></div>}
          </CardHeader>
          <CardBody className="gap-4">
            {results.length === 0 ? <Alert color="default" variant="flat" title="等待输入">填写 JSON 文本和至少一个路径后，会在此处实时显示结果。</Alert> : <Accordion selectionMode="multiple" defaultExpandedKeys={results.map((result) => result.path)} variant="bordered">
              {results.map((result) => <AccordionItem key={result.path} aria-label={result.path} title={<div className="flex flex-wrap items-center gap-2"><Code color="primary">{result.path}</Code><span className="text-xs text-default-500">命中 {result.success}/{result.total}</span></div>} subtitle={result.errors.length ? `${result.errors.length} 条问题` : "全部行均成功"}>
                <div className="flex flex-col gap-3 pb-2">
                  <Textarea aria-label={`${result.path} 输出`} value={outputFor(result, jsonMode)} isReadOnly minRows={Math.min(Math.max(result.total, 3), 10)} variant="bordered" classNames={{ input: "font-mono text-xs" }} />
                  {result.values.map((entry) => <ValuePreview key={entry.line} entry={entry} jsonMode={jsonMode} />)}
                  {result.errors.length > 0 && <ol className="list-inside list-decimal space-y-1 text-xs text-danger">{result.errors.map((error, index) => <li key={`${error.line}-${index}`}>{error.line ? `第 ${error.line} 行：` : "路径："}{error.message}</li>)}</ol>}
                </div>
              </AccordionItem>)}
            </Accordion>}
          </CardBody>
          <CardFooter className="flex flex-wrap items-center justify-between gap-3 border-t border-default-100 px-6 py-3">
            <Switch size="sm" isSelected={jsonMode} onValueChange={setJsonMode}>JSON 序列化显示</Switch>
            <Button size="sm" color="primary" variant="flat" onPress={copyAll} isDisabled={!results.length}>复制全部结果</Button>
          </CardFooter>
        </Card>
      </div>

      <Accordion variant="bordered">
        <AccordionItem key="guide" aria-label="使用说明" title="路径语法与使用说明" subtitle="支持批量提取、通配和深层搜索">
          <div className="flex flex-col gap-3 pb-2 text-sm text-default-600">
            <Alert color="primary" variant="flat" title="实时处理">无需提交按钮。输入 JSON 或路径后结果立即刷新；可用“JSON 序列化显示”保留字符串引号和格式。</Alert>
            <div className="grid gap-2 sm:grid-cols-2"><Code className="whitespace-normal">$.user.name：读取嵌套字段</Code><Code className="whitespace-normal">$.items[0].title：读取数组下标</Code><Code className="whitespace-normal">$.items[*].title：读取全部数组项</Code><Code className="whitespace-normal">..price：搜索任意层级的 price</Code></div>
            <p>未命中时会结合当前 JSON 中的实际字段给出最接近的路径建议。每行 JSON 独立处理，因此错误会标注对应输入行号。</p>
            <p>快捷键 <Kbd keys={["ctrl"]}>Enter</Kbd> 可继续在文本框内换行；不需要手动执行提取。</p>
          </div>
        </AccordionItem>
      </Accordion>
    </div>
  );
}

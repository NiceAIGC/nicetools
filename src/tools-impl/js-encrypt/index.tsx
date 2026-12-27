import { useRef, useState, type DragEvent } from "react";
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
  Input,
  Select,
  SelectItem,
  Textarea,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import {
  obfuscateJavaScript,
  parseAllowedDomains,
  type ObfuscationPreset,
  type ObfuscationResult,
} from "./obfuscate";

const EXAMPLE_JS = `// NiceTools JS 混淆加密示例
function greet(name) {
  const text = \`Hello, \${name}!\`;
  console.log(text);
  return text;
}

const result = greet("NiceTools");
window.__niceJsDemo = result;
`;

const MAX_JS_FILE_BYTES = 5 * 1024 * 1024;

const PRESET_DESCRIPTIONS: Record<ObfuscationPreset, string> = {
  light: "Base64 编码包装：体积增加最少，适合仅想隐藏源码明文的场景。",
  standard: "随机 XOR 密钥 + Base64 分块 + 间接 eval，推荐用于一般前端代码交付。",
  strong: "额外加入完整性校验、分块倒序与随机变量名，保护强度更高、体积更大。",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

export default function JsEncrypt() {
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState("");
  const [preset, setPreset] = useState<ObfuscationPreset>("standard");
  const [domainsInput, setDomainsInput] = useState("");
  const [redirectInput, setRedirectInput] = useState("");
  const [result, setResult] = useState<ObfuscationResult | null>(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const currentHost = typeof window !== "undefined" ? window.location.hostname : "";
  const parsedDomains = parseAllowedDomains(domainsInput);
  const domainSummary =
    parsedDomains.domains.length > 0
      ? `已设置 ${parsedDomains.domains.length} 个域名`
      : "未限制运行域名";
  const inputBytes = source ? new Blob([source]).size : 0;

  function clearOutput() {
    setResult(null);
    setError("");
  }

  function changeSource(value: string) {
    setSource(value);
    setFileName("");
    clearOutput();
  }

  function changeDomains(value: string) {
    setDomainsInput(value);
    clearOutput();
  }

  function changeRedirect(value: string) {
    setRedirectInput(value);
    clearOutput();
  }

  async function loadFile(file: File) {
    const isScript =
      file.type === "text/javascript" ||
      file.type === "application/javascript" ||
      file.type === "text/plain" ||
      /\.(js|mjs|cjs|txt)$/i.test(file.name);
    if (!isScript) {
      addToast({ title: "请选择 JS、MJS、CJS 或 TXT 文件", color: "danger" });
      return;
    }
    if (file.size > MAX_JS_FILE_BYTES) {
      addToast({ title: "JS 文件不能超过 5 MiB", color: "danger" });
      return;
    }
    try {
      const text = await file.text();
      setSource(text);
      setFileName(file.name);
      clearOutput();
    } catch {
      addToast({ title: "读取文件失败，请重试", color: "danger" });
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void loadFile(file);
  }

  function fillExample() {
    setSource(EXAMPLE_JS);
    setFileName("");
    clearOutput();
  }

  function clearAll() {
    setSource("");
    setFileName("");
    clearOutput();
  }

  function runObfuscate() {
    if (!source.trim()) {
      setError("请输入需要混淆加密的 JS 代码");
      return;
    }
    if (parsedDomains.invalid.length > 0) {
      const message = `域名格式无效：${parsedDomains.invalid.join("、")}`;
      setError(message);
      addToast({ title: "域名格式无效", description: message, color: "danger" });
      return;
    }
    if (redirectInput.trim() && parsedDomains.domains.length === 0) {
      setError("设置非白名单跳转地址前，请先填写安全域名");
      return;
    }
    try {
      const next = obfuscateJavaScript(source, {
        preset,
        allowedDomains: parsedDomains.domains,
        redirectUrl: redirectInput,
      });
      setResult(next);
      setError("");
    } catch (reason: unknown) {
      const message = reason instanceof Error ? reason.message : "混淆加密失败";
      setError(message);
      addToast({ title: "生成失败", description: message, color: "danger" });
    }
  }

  async function copyResult() {
    if (!result) return;
    const copied = await copyText(result.code);
    addToast({
      title: copied ? "混淆结果已复制" : "复制失败，请手动选择代码",
      color: copied ? "success" : "danger",
    });
  }

  function downloadResult() {
    if (!result) return;
    const base = fileName
      .replace(/\.(m?js|cjs|txt)$/i, "")
      .replace(/[\\/:*?"<>|]+/g, "-")
      .trim();
    const blob = new Blob([result.code], { type: "text/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${base || "js-obfuscated"}.obfuscated.js`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    addToast({ title: "已开始下载混淆结果", color: "success" });
  }

  const sizeDelta =
    result && result.inputBytes > 0
      ? `${result.outputBytes >= result.inputBytes ? "+" : ""}${(
          ((result.outputBytes - result.inputBytes) / result.inputBytes) *
          100
        ).toFixed(1)}%`
      : "";

  return (
    <div
      className="relative flex min-w-0 flex-col gap-4"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".js,.mjs,.cjs,.txt,text/javascript,application/javascript,text/plain"
        className="hidden"
        aria-label="选择 JS 文件"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void loadFile(file);
        }}
      />

      <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-foreground">JS 源码</p>
              <p className="mt-1 text-xs text-default-500">
                粘贴代码或拖入 JS 文件，选择预设后生成可直接运行的混淆脚本
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {fileName ? (
                <Chip size="sm" variant="flat" className="max-w-[160px]" title={fileName}>
                  {fileName}
                </Chip>
              ) : null}
              {source ? (
                <Chip size="sm" variant="flat">
                  {formatBytes(inputBytes)}
                </Chip>
              ) : null}
            </div>
          </CardHeader>
          <CardBody className="gap-4">
            <Textarea
              aria-label="JS 源码"
              label="JS 代码"
              labelPlacement="outside"
              placeholder="在此粘贴 JavaScript 源码"
              value={source}
              onValueChange={changeSource}
              minRows={14}
              maxRows={26}
              variant="bordered"
              spellCheck="false"
              classNames={{ input: "font-mono text-xs leading-5" }}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                  event.preventDefault();
                  runObfuscate();
                }
              }}
            />

            <div className="flex flex-col gap-2">
              <Select
                aria-label="混淆预设"
                label="混淆预设"
                labelPlacement="outside"
                size="sm"
                disallowEmptySelection
                selectedKeys={[preset]}
                onChange={(event) => {
                  setPreset(event.target.value as ObfuscationPreset);
                  clearOutput();
                }}
              >
                <SelectItem key="light">轻量混淆（Base64 包装）</SelectItem>
                <SelectItem key="standard">标准混淆（XOR + 分块）</SelectItem>
                <SelectItem key="strong">强化混淆（完整性校验 + 分块倒序）</SelectItem>
              </Select>
              <p className="text-xs text-default-500">{PRESET_DESCRIPTIONS[preset]}</p>
            </div>

            <Accordion variant="bordered" selectionMode="single">
              <AccordionItem
                key="domain"
                aria-label="域名锁定与跳转"
                title="域名锁定与跳转（可选）"
                subtitle={domainSummary}
              >
                <div className="flex flex-col gap-3 pb-1">
                  <Textarea
                    aria-label="允许运行的域名"
                    label="允许运行的域名"
                    labelPlacement="outside"
                    placeholder="example.com, *.example.com"
                    value={domainsInput}
                    onValueChange={changeDomains}
                    minRows={2}
                    maxRows={4}
                    variant="bordered"
                    classNames={{ input: "font-mono text-xs" }}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="flat"
                      isDisabled={!currentHost}
                      onPress={() => changeDomains(currentHost)}
                    >
                      填入当前域名{currentHost ? `（${currentHost}）` : ""}
                    </Button>
                    <span className="text-xs text-default-400">
                      逗号或换行分隔；*.example.com 同时匹配根域和子域
                    </span>
                  </div>
                  {parsedDomains.invalid.length > 0 ? (
                    <p role="alert" className="text-xs text-danger">
                      无效域名：{parsedDomains.invalid.join("、")}
                    </p>
                  ) : null}
                  <Input
                    size="sm"
                    label="非白名单跳转地址（可选）"
                    labelPlacement="outside"
                    placeholder="https://example.com/"
                    value={redirectInput}
                    onValueChange={changeRedirect}
                    isDisabled={parsedDomains.domains.length === 0}
                    variant="bordered"
                    description="不填跳转地址时，非白名单域名将不执行代码；需先填写安全域名。"
                  />
                </div>
              </AccordionItem>
            </Accordion>

            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" color="primary" onPress={runObfuscate}>
                混淆加密
              </Button>
              <Button
                size="sm"
                variant="flat"
                onPress={() => fileInputRef.current?.click()}
              >
                上传 JS
              </Button>
              <Button size="sm" variant="flat" onPress={fillExample}>
                查看示例
              </Button>
              <Button
                size="sm"
                variant="light"
                color="danger"
                isDisabled={!source && !fileName && !result}
                onPress={clearAll}
              >
                清空
              </Button>
              <span className="ml-auto hidden text-xs text-default-400 sm:inline">
                Ctrl/⌘ + Enter 生成
              </span>
            </div>
          </CardBody>
        </Card>

        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-foreground">混淆结果</p>
              <p className="mt-1 text-xs text-default-500">
                生成的脚本保留原执行语义，可直接替换原 JS 文件使用
              </p>
            </div>
            {result ? (
              <div className="flex flex-wrap gap-1.5">
                <Chip size="sm" variant="flat">
                  输出 {formatBytes(result.outputBytes)}
                </Chip>
                <Chip size="sm" variant="flat">
                  分块 {result.chunks}
                </Chip>
                {sizeDelta ? (
                  <Chip
                    size="sm"
                    variant="flat"
                    color={result.outputBytes > result.inputBytes ? "warning" : "success"}
                  >
                    体积 {sizeDelta}
                  </Chip>
                ) : null}
              </div>
            ) : null}
          </CardHeader>
          <CardBody className="gap-3">
            {error ? (
              <Alert color="danger" variant="flat" title="无法生成" description={error} />
            ) : null}
            {result ? (
              <pre
                aria-label="JS 混淆结果"
                className="max-h-[560px] min-h-[320px] overflow-auto whitespace-pre-wrap break-all rounded-medium border border-default-200 bg-default-50 p-3 font-mono text-xs leading-5 text-foreground"
              >
                {result.code}
              </pre>
            ) : !error ? (
              <Alert color="default" variant="flat" title="等待生成">
                填写 JS 代码并选择预设后点击「混淆加密」；也可先用「查看示例」体验。
              </Alert>
            ) : null}
          </CardBody>
          <CardFooter className="flex flex-wrap items-center justify-between gap-3 border-t border-default-100 px-6 py-3">
            <span className="text-xs text-default-400">
              输出使用间接 eval 执行，若目标页面 CSP 禁止 unsafe-eval 需调整策略
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="flat"
                isDisabled={!result}
                onPress={() => void copyResult()}
              >
                复制结果
              </Button>
              <Button
                size="sm"
                color="primary"
                isDisabled={!result}
                onPress={downloadResult}
              >
                下载 JS
              </Button>
            </div>
          </CardFooter>
        </Card>
      </div>

      <Accordion variant="bordered">
        <AccordionItem
          key="guide"
          aria-label="使用说明与安全边界"
          title="使用说明与安全边界"
          subtitle="本地混淆、域名锁定与体积说明"
        >
          <div className="flex flex-col gap-3 pb-2 text-sm text-default-600">
            <Alert color="primary" variant="flat" title="全部在浏览器本地处理">
              源码不会上传到服务器；每次生成都会随机产生新的密钥与变量名，可反复生成不同版本。
            </Alert>
            <div className="grid gap-2 sm:grid-cols-2">
              <p>轻量混淆：仅 Base64 包装，体积最小。</p>
              <p>标准混淆：随机 XOR 密钥 + Base64 分块，适合一般代码交付。</p>
              <p>强化混淆：额外校验数据完整性，篡改或截断后不会执行。</p>
              <p>域名锁定：仅在指定域名（及子域）运行，其他域名可停止或跳转。</p>
            </div>
            <p>
              混淆的本质是提高阅读和还原成本，<strong>不是真正的加密</strong>；密钥与解码逻辑都包含在产物中，不能替代服务端鉴权或密钥管理。请勿用于保存密码、支付密钥等机密信息。
            </p>
          </div>
        </AccordionItem>
      </Accordion>

      {dragging ? (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-large border-2 border-dashed border-primary bg-primary-50/90 text-base font-medium text-primary dark:bg-primary-50/10">
          松开以载入 JS 文件
        </div>
      ) : null}
    </div>
  );
}

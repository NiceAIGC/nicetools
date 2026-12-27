import { useMemo, useRef, useState, type DragEvent } from "react";
import {
  addToast,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Chip,
  Select,
  SelectItem,
  Switch,
  Tab,
  Tabs,
  Textarea,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import {
  BATCH_TYPES,
  MIXED_RULES,
  maskText,
  type BatchType,
  type MaskMode,
  type MixedRule,
} from "./mask";

const EXAMPLE_TEXT = `张三丰
13800138000
11010519491231002X
zhangsan@example.com
6222021234567890123

混合文本：联系人李四，手机 +86 13912345678，身份证 11010519900307123X，邮箱 lisi@example.com，银行卡 6222021234567890123。`;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

function defaultRules(): Record<MixedRule, boolean> {
  return { phone: true, idcard: true, email: true, bankcard: true };
}

export default function DataMasking() {
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<MaskMode>("mixed");
  const [batchType, setBatchType] = useState<BatchType>("phone");
  const [rules, setRules] = useState<Record<MixedRule, boolean>>(defaultRules);
  const [fileName, setFileName] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const result = useMemo(
    () => maskText(input, { mode, batchType, rules }),
    [input, mode, batchType, rules],
  );

  const activeRuleCount =
    mode === "batch" ? 1 : MIXED_RULES.filter((rule) => rules[rule.key]).length;
  const changedRuleChips = BATCH_TYPES.filter((item) => result.counts[item.key] > 0);

  async function loadFile(file: File) {
    const isText =
      file.type === "text/plain" ||
      file.type === "text/csv" ||
      /\.(txt|csv|log)$/i.test(file.name);
    if (!isText) {
      addToast({ title: "请选择 TXT、CSV 或 LOG 文本文件", color: "danger" });
      return;
    }
    if (file.size > MAX_TEXT_FILE_BYTES) {
      addToast({ title: "文本文件不能超过 2 MiB", color: "danger" });
      return;
    }
    try {
      const text = await file.text();
      setInput(text);
      setFileName(file.name);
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
    setMode("mixed");
    setRules(defaultRules());
    setInput(EXAMPLE_TEXT);
    setFileName("");
  }

  function clearAll() {
    setInput("");
    setFileName("");
  }

  async function copyOutput() {
    const copied = await copyText(result.output);
    addToast({
      title: copied ? "脱敏结果已复制" : "复制失败，请手动选择文本",
      color: copied ? "success" : "danger",
    });
  }

  function downloadTxt() {
    const base = fileName.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "-").trim();
    const blob = new Blob([result.output], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${base || "masked"}-masked.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    addToast({ title: "已开始下载脱敏结果", color: "success" });
  }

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
        accept=".txt,.csv,.log,text/plain,text/csv"
        className="hidden"
        aria-label="选择待脱敏文本文件"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void loadFile(file);
        }}
      />

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-foreground">待脱敏文本</p>
              <p className="mt-1 text-xs text-default-500">
                每行一条数据或直接粘贴混合文本，全部在浏览器本地处理
              </p>
            </div>
            {fileName ? (
              <Chip size="sm" variant="flat" className="max-w-[180px]" title={fileName}>
                {fileName}
              </Chip>
            ) : null}
          </CardHeader>
          <CardBody className="gap-4">
            <Tabs
              aria-label="脱敏模式"
              selectedKey={mode}
              onSelectionChange={(key) => setMode(key as MaskMode)}
              variant="underlined"
              color="primary"
              classNames={{ base: "w-full", panel: "pt-3" }}
            >
              <Tab key="batch" title="按行批量（每行一条）">
                <div className="flex flex-col gap-2">
                  <Select
                    aria-label="批量脱敏数据类型"
                    label="数据类型"
                    labelPlacement="outside"
                    size="sm"
                    disallowEmptySelection
                    selectedKeys={[batchType]}
                    onChange={(event) => setBatchType(event.target.value as BatchType)}
                  >
                    {BATCH_TYPES.map((item) => (
                      <SelectItem key={item.key}>{item.label}</SelectItem>
                    ))}
                  </Select>
                  <p className="text-xs text-default-400">
                    每行作为一条数据套用所选规则；姓名会隐藏每个词中间字符，非匹配内容保持原样。
                  </p>
                </div>
              </Tab>
              <Tab key="mixed" title="混合文本自动识别">
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {MIXED_RULES.map((rule) => (
                      <Switch
                        key={rule.key}
                        size="sm"
                        isSelected={rules[rule.key]}
                        onValueChange={(value) =>
                          setRules((previous) => ({ ...previous, [rule.key]: value }))
                        }
                      >
                        {rule.label}
                      </Switch>
                    ))}
                  </div>
                  <p className="text-xs text-default-400">
                    自动识别整段文本中的手机号、身份证号、邮箱和银行卡号并按规则打码；姓名因上下文歧义请在按行批量模式处理。
                  </p>
                </div>
              </Tab>
            </Tabs>

            <Textarea
              aria-label="待脱敏文本"
              placeholder="粘贴需要脱敏的内容，或拖入 TXT / CSV / LOG 文件"
              value={input}
              onValueChange={(value) => {
                setInput(value);
                setFileName("");
              }}
              minRows={14}
              maxRows={26}
              variant="bordered"
              classNames={{ input: "font-mono text-xs leading-5" }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="flat"
                onPress={() => fileInputRef.current?.click()}
              >
                上传 TXT
              </Button>
              <Button size="sm" variant="flat" onPress={fillExample}>
                查看示例
              </Button>
              <Button
                size="sm"
                variant="light"
                color="danger"
                isDisabled={!input && !fileName}
                onPress={clearAll}
              >
                清空
              </Button>
              <span className="ml-auto text-xs text-default-400">
                已启用 {activeRuleCount} 项规则
              </span>
            </div>
          </CardBody>
        </Card>

        <Card shadow="sm" className="min-w-0 border border-default-200">
          <CardHeader className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-semibold text-foreground">脱敏结果</p>
              <p className="mt-1 text-xs text-default-500">
                实时更新；星号遮盖保留必要格式，数量为命中的敏感项个数
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Chip size="sm" color={result.total > 0 ? "success" : "default"} variant="flat">
                已脱敏 {result.total} 处
              </Chip>
              {result.totalLines > 0 ? (
                <Chip size="sm" variant="flat">
                  影响 {result.changedLines}/{result.totalLines} 行
                </Chip>
              ) : null}
            </div>
          </CardHeader>
          <CardBody className="gap-3">
            <Textarea
              aria-label="脱敏结果"
              value={result.output}
              isReadOnly
              minRows={14}
              maxRows={26}
              variant="bordered"
              placeholder="脱敏后的结果会显示在这里"
              classNames={{ input: "font-mono text-xs leading-5" }}
            />
            <div className="flex flex-wrap items-center gap-2">
              {changedRuleChips.length > 0 ? (
                changedRuleChips.map((item) => (
                  <Chip key={item.key} size="sm" variant="flat">
                    {item.label} {result.counts[item.key]} 处
                  </Chip>
                ))
              ) : input.trim() ? (
                <Chip size="sm" variant="flat" color="warning">
                  未命中任何已启用规则
                </Chip>
              ) : (
                <span className="text-xs text-default-400">
                  输入内容后自动更新结果与命中统计
                </span>
              )}
            </div>
          </CardBody>
          <CardFooter className="flex flex-wrap items-center justify-between gap-3 border-t border-default-100 px-6 py-3">
            <Button
              size="sm"
              variant="flat"
              isDisabled={!result.output}
              onPress={() => void copyOutput()}
            >
              复制结果
            </Button>
            <Button
              size="sm"
              color="primary"
              isDisabled={!result.output}
              onPress={downloadTxt}
            >
              导出 TXT
            </Button>
          </CardFooter>
        </Card>
      </div>

      <Card shadow="sm" className="border border-default-200">
        <CardBody className="gap-2 p-4 text-xs text-default-500">
          <p className="font-medium text-foreground">脱敏规则说明</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {BATCH_TYPES.map((item) => (
              <p key={item.key}>
                <span className="font-medium text-default-600">{item.label}：</span>
                {item.example}
              </p>
            ))}
          </div>
          <p className="text-default-400">
            所有处理均在浏览器本地完成，文本不会上传到服务器；请确认脱敏后的数据仍满足业务使用要求。
          </p>
        </CardBody>
      </Card>

      {dragging ? (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-large border-2 border-dashed border-primary bg-primary-50/90 text-base font-medium text-primary dark:bg-primary-50/10">
          松开以载入文本文件
        </div>
      ) : null}
    </div>
  );
}

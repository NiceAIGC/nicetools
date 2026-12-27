import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Accordion,
  AccordionItem,
  addToast,
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  Chip,
  Input,
  NumberInput,
  Progress,
  Select,
  SelectItem,
  Textarea,
} from "@heroui/react";
import { copyText } from "../../utils/copyText";
import {
  algorithmLabel,
  coerceEntry,
  entryKey,
  formatOtpCode,
  generateHotp,
  generateRandomSecret,
  makeEntryId,
  parseOtpInput,
  totpRemaining,
  type OtpAlgorithm,
  type OtpConfig,
  type OtpDigits,
  type OtpEntry,
  type OtpType,
} from "./totp";

const STORAGE_KEY = "nicetools.two-factor.entries.v1";
const EXAMPLE_URI =
  "otpauth://totp/NiceTools:demo?secret=JBSWY3DPEHPK3PXP&issuer=NiceTools&algorithm=SHA1&digits=6&period=30";

type ManualSettings = Omit<OtpConfig, "secret">;

const DEFAULT_MANUAL: ManualSettings = {
  label: "",
  issuer: "",
  type: "totp",
  algorithm: "SHA1",
  digits: 6,
  period: 30,
  counter: 0,
};

function extractEntryList(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && "entries" in value && Array.isArray(value.entries)) {
    return value.entries;
  }
  return null;
}

function loadSavedEntries(): OtpEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const list = extractEntryList(parsed) ?? [];
    return list.map(coerceEntry).filter((entry): entry is OtpEntry => entry !== null);
  } catch {
    return [];
  }
}

function OtpView({
  entry,
  nowMs,
  extraActions,
  onNextHotp,
  onDelete,
}: {
  entry: OtpEntry;
  nowMs: number;
  extraActions?: ReactNode;
  onNextHotp?: () => void;
  onDelete?: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");

  const totp = entry.type === "totp" ? totpRemaining(entry.period, nowMs) : null;
  const counter = entry.type === "totp" ? (totp?.counter ?? 0) : entry.counter;
  const remaining = totp?.remaining ?? 0;
  const progress = totp?.progress ?? 0;

  useEffect(() => {
    let active = true;
    setCode("");
    setError("");
    generateHotp(entry.secret, counter, entry.digits, entry.algorithm)
      .then((nextCode) => {
        if (active) setCode(nextCode);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "验证码生成失败");
        }
      });
    return () => {
      active = false;
    };
  }, [entry.secret, entry.algorithm, entry.digits, counter]);

  async function copyCode() {
    if (!code) return;
    const copied = await copyText(code);
    addToast({
      title: copied ? "验证码已复制" : "复制失败，请手动选择验证码",
      color: copied ? "success" : "danger",
    });
  }

  return (
    <div className="rounded-large border border-default-200 bg-default-50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate font-semibold text-foreground">
              {entry.label || "未命名账户"}
            </p>
            {entry.issuer ? (
              <Chip size="sm" variant="flat">
                {entry.issuer}
              </Chip>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-default-500">
            {entry.type.toUpperCase()} · {algorithmLabel(entry.algorithm)} · {entry.digits} 位 ·{" "}
            {entry.type === "totp" ? `${entry.period} 秒` : `计数器 #${entry.counter}`}
          </p>
        </div>
        <Chip
          size="sm"
          variant="flat"
          color={entry.type === "totp" ? "primary" : "secondary"}
        >
          {entry.type.toUpperCase()}
        </Chip>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-default-400">当前验证码</p>
          <p
            aria-label="当前验证码"
            className="mt-1 font-mono text-3xl font-bold tracking-[0.16em] text-foreground sm:text-4xl"
          >
            {code ? formatOtpCode(code) : "······"}
          </p>
        </div>
        {entry.type === "totp" ? (
          <div className="text-right">
            <p className="text-xs text-default-500">剩余时间</p>
            <p className="font-mono text-xl font-semibold text-foreground">
              {Math.ceil(remaining)}s
            </p>
          </div>
        ) : null}
      </div>

      {entry.type === "totp" ? (
        <Progress
          aria-label="验证码剩余时间"
          value={progress}
          size="sm"
          color={remaining <= 5 ? "warning" : "primary"}
          showValueLabel={false}
          className="mt-3"
        />
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="flat"
          isDisabled={!code}
          onPress={() => void copyCode()}
        >
          复制验证码
        </Button>
        {entry.type === "hotp" && onNextHotp ? (
          <Button size="sm" variant="flat" onPress={onNextHotp}>
            计数器 +1
          </Button>
        ) : null}
        {extraActions}
        {onDelete ? (
          <Button
            size="sm"
            variant="light"
            color="danger"
            className="ml-auto"
            onPress={onDelete}
          >
            删除
          </Button>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default function TwoFactor() {
  const [input, setInput] = useState("");
  const [manual, setManual] = useState<ManualSettings>(() => ({ ...DEFAULT_MANUAL }));
  const [saved, setSaved] = useState<OtpEntry[]>(loadSavedEntries);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  const trimmedInput = input.trim();
  const isUriInput = /^otpauth:\/\//i.test(trimmedInput);
  let draft: OtpConfig | null = null;
  let draftError = "";
  if (trimmedInput) {
    try {
      draft = parseOtpInput(trimmedInput, manual).config;
    } catch (reason: unknown) {
      draftError = reason instanceof Error ? reason.message : "无法解析密钥";
    }
  }
  const draftEntry: OtpEntry | null = draft ? { ...draft, id: "preview" } : null;
  const manualSummary = `${manual.type.toUpperCase()} · ${algorithmLabel(manual.algorithm)} · ${manual.digits} 位 · ${
    manual.type === "totp" ? `${manual.period} 秒` : `计数器 ${manual.counter}`
  }`;

  function updateManual<K extends keyof ManualSettings>(key: K, value: ManualSettings[K]) {
    setManual((previous) => ({ ...previous, [key]: value }));
  }

  function saveEntries(next: OtpEntry[]): boolean {
    setSaved(next);
    if (typeof window === "undefined") return false;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return true;
    } catch {
      return false;
    }
  }

  function addDraft() {
    if (!draft) return;
    if (saved.some((entry) => entryKey(entry) === entryKey(draft))) {
      addToast({ title: "该验证条目已存在，无需重复添加", color: "warning" });
      return;
    }
    const entry: OtpEntry = { ...draft, id: makeEntryId() };
    const persisted = saveEntries([...saved, entry]);
    if (persisted) {
      addToast({ title: "已添加到我的验证器", color: "success" });
    } else {
      addToast({
        title: "已添加到当前页面，但本地存储不可用",
        description: "刷新后可能丢失，请及时导出备份",
        color: "warning",
      });
    }
    setInput("");
    setManual((previous) => ({ ...previous, label: "", issuer: "" }));
  }

  function deleteEntry(id: string) {
    const target = saved.find((entry) => entry.id === id);
    const persisted = saveEntries(saved.filter((entry) => entry.id !== id));
    addToast({
      title: target ? `已删除 ${target.label}` : "已删除验证器",
      description: persisted ? undefined : "本地存储不可用，刷新后状态可能不一致",
      color: persisted ? "default" : "warning",
    });
  }

  function incrementHotp(id: string) {
    const next = saved.map((entry) =>
      entry.id === id && entry.type === "hotp"
        ? { ...entry, counter: entry.counter + 1 }
        : entry,
    );
    const persisted = saveEntries(next);
    if (!persisted) {
      addToast({ title: "计数器已更新，但本地存储不可用", color: "warning" });
    }
  }

  function loadExample() {
    setInput(EXAMPLE_URI);
  }

  function clearDraft() {
    setInput("");
    setManual({ ...DEFAULT_MANUAL });
  }

  function exportEntries() {
    try {
      const payload = {
        version: 1,
        exported_at: new Date().toISOString(),
        entries: saved,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `nice-2fa-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      addToast({
        title: "已导出备份",
        description: "备份文件包含明文密钥，请妥善保管",
        color: "success",
      });
    } catch {
      addToast({ title: "导出失败，请重试", color: "danger" });
    }
  }

  async function importFile(file: File) {
    setImporting(true);
    try {
      if (file.size > 2 * 1024 * 1024) {
        throw new Error("导入文件不能超过 2 MiB");
      }
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("JSON 文件格式不正确");
      }
      const list = extractEntryList(parsed);
      if (!list) throw new Error("文件中没有 entries 列表");
      const imported = list.map(coerceEntry).filter((entry): entry is OtpEntry => entry !== null);
      if (imported.length === 0) throw new Error("未找到有效的验证条目");

      const next = [...saved];
      const keys = new Set(saved.map(entryKey));
      const ids = new Set(saved.map((entry) => entry.id));
      let added = 0;
      for (const entry of imported) {
        const key = entryKey(entry);
        if (keys.has(key)) continue;
        let id = entry.id;
        while (ids.has(id)) id = makeEntryId();
        ids.add(id);
        keys.add(key);
        next.push({ ...entry, id });
        added += 1;
      }
      if (added === 0) {
        addToast({ title: "没有新增条目（均已存在）", color: "warning" });
        return;
      }
      const persisted = saveEntries(next);
      addToast({
        title: `已导入 ${added} 条验证器`,
        description: persisted ? undefined : "本地存储不可用，刷新后可能丢失",
        color: persisted ? "success" : "warning",
      });
    } catch (reason: unknown) {
      addToast({
        title: "导入失败",
        description: reason instanceof Error ? reason.message : "文件无效",
        color: "danger",
      });
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,0.98fr)_minmax(0,1.02fr)]">
      <Card shadow="sm" className="min-w-0 border border-default-200">
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-semibold text-foreground">快速生成 / 解析 otpauth://</p>
            <p className="mt-1 text-xs text-default-500">
              输入 Base32 密钥或 otpauth:// 链接即时生成验证码，全部在浏览器本地计算
            </p>
          </div>
        </CardHeader>
        <CardBody className="gap-4">
          <Textarea
            aria-label="2FA 密钥或 otpauth:// 链接"
            label="2FA 密钥 / otpauth:// 链接"
            labelPlacement="outside"
            placeholder="粘贴 Base32 密钥（可含空格）或 otpauth://totp/... 链接"
            value={input}
            onValueChange={setInput}
            minRows={2}
            maxRows={5}
            variant="bordered"
            classNames={{ input: "font-mono text-sm break-all" }}
            spellCheck="false"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="flat"
              onPress={() => setInput(generateRandomSecret())}
            >
              随机密钥
            </Button>
            <Button size="sm" variant="flat" onPress={loadExample}>
              查看示例
            </Button>
            <Button
              size="sm"
              variant="light"
              color="danger"
              isDisabled={!input && !manual.label && !manual.issuer}
              onPress={clearDraft}
            >
              清空
            </Button>
          </div>

          {isUriInput ? (
            <p className="text-xs text-default-400">
              已识别 otpauth:// 链接，参数从链接读取；下方手动参数不生效。
            </p>
          ) : null}
          {trimmedInput && draftError ? (
            <Alert
              color="danger"
              variant="flat"
              title="无法识别密钥"
              description={draftError}
            />
          ) : null}

          <Accordion variant="bordered" selectionMode="single">
            <AccordionItem
              key="advanced"
              aria-label="手动参数"
              title="手动参数"
              subtitle={`${manualSummary}${isUriInput ? "（链接参数优先）" : ""}`}
            >
              <div className="grid grid-cols-1 gap-3 pb-1 sm:grid-cols-2">
                <Input
                  size="sm"
                  label="账户名称"
                  labelPlacement="outside"
                  placeholder="如：GitHub 主账号"
                  value={manual.label}
                  onValueChange={(value) => updateManual("label", value)}
                  isDisabled={isUriInput}
                  variant="bordered"
                />
                <Input
                  size="sm"
                  label="发行方 / 服务"
                  labelPlacement="outside"
                  placeholder="如：GitHub"
                  value={manual.issuer}
                  onValueChange={(value) => updateManual("issuer", value)}
                  isDisabled={isUriInput}
                  variant="bordered"
                />
                <Select
                  size="sm"
                  label="类型"
                  labelPlacement="outside"
                  disallowEmptySelection
                  selectedKeys={[manual.type]}
                  isDisabled={isUriInput}
                  onChange={(event) => updateManual("type", event.target.value as OtpType)}
                >
                  <SelectItem key="totp">TOTP（时间）</SelectItem>
                  <SelectItem key="hotp">HOTP（计数器）</SelectItem>
                </Select>
                <Select
                  size="sm"
                  label="算法"
                  labelPlacement="outside"
                  disallowEmptySelection
                  selectedKeys={[manual.algorithm]}
                  isDisabled={isUriInput}
                  onChange={(event) =>
                    updateManual("algorithm", event.target.value as OtpAlgorithm)
                  }
                >
                  <SelectItem key="SHA1">SHA-1</SelectItem>
                  <SelectItem key="SHA256">SHA-256</SelectItem>
                  <SelectItem key="SHA512">SHA-512</SelectItem>
                </Select>
                <Select
                  size="sm"
                  label="位数"
                  labelPlacement="outside"
                  disallowEmptySelection
                  selectedKeys={[String(manual.digits)]}
                  isDisabled={isUriInput}
                  onChange={(event) =>
                    updateManual("digits", Number(event.target.value) as OtpDigits)
                  }
                >
                  <SelectItem key="6">6 位</SelectItem>
                  <SelectItem key="8">8 位</SelectItem>
                </Select>
                <NumberInput
                  size="sm"
                  label="周期（秒）"
                  labelPlacement="outside"
                  minValue={1}
                  maxValue={3600}
                  value={manual.period}
                  isDisabled={isUriInput || manual.type === "hotp"}
                  onValueChange={(value) => {
                    if (Number.isFinite(value)) {
                      updateManual("period", Math.min(3600, Math.max(1, Math.round(value))));
                    }
                  }}
                />
                <NumberInput
                  size="sm"
                  label="HOTP 计数器"
                  labelPlacement="outside"
                  minValue={0}
                  maxValue={Number.MAX_SAFE_INTEGER}
                  value={manual.counter}
                  isDisabled={isUriInput || manual.type === "totp"}
                  onValueChange={(value) => {
                    if (Number.isFinite(value)) {
                      updateManual("counter", Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value))));
                    }
                  }}
                />
              </div>
            </AccordionItem>
          </Accordion>

          {draftEntry ? (
            <OtpView
              entry={draftEntry}
              nowMs={nowMs}
              extraActions={
                <Button size="sm" color="primary" onPress={addDraft}>
                  保存到我的验证器
                </Button>
              }
            />
          ) : (
            <Alert
              color="default"
              variant="flat"
              title={trimmedInput ? "修正密钥后即可生成验证码" : "等待输入密钥"}
            >
              支持 Base32 密钥（A–Z、2–7）或标准 otpauth://totp / hotp 链接；验证码只在本机计算。
            </Alert>
          )}
        </CardBody>
      </Card>

      <Card shadow="sm" className="min-w-0 border border-default-200">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold text-foreground">
              我的验证器
              {saved.length > 0 ? (
                <span className="ml-2 text-sm font-normal text-default-500">{saved.length} 条</span>
              ) : null}
            </p>
            <p className="mt-1 text-xs text-default-500">
              保存在当前浏览器 localStorage；导入/导出备份包含明文密钥，请妥善保管
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              aria-label="导入 2FA 备份 JSON"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void importFile(file);
              }}
            />
            <Button
              size="sm"
              variant="flat"
              isDisabled={saved.length === 0}
              onPress={exportEntries}
            >
              导出 JSON
            </Button>
            <Button
              size="sm"
              variant="flat"
              isLoading={importing}
              onPress={() => importInputRef.current?.click()}
            >
              导入 JSON
            </Button>
          </div>
        </CardHeader>
        <CardBody className="gap-3">
          {saved.length > 0 ? (
            saved.map((entry) => (
              <OtpView
                key={entry.id}
                entry={entry}
                nowMs={nowMs}
                onDelete={() => deleteEntry(entry.id)}
                onNextHotp={entry.type === "hotp" ? () => incrementHotp(entry.id) : undefined}
              />
            ))
          ) : (
            <Alert color="default" variant="flat" title="还没有保存的验证器">
              在上方输入密钥或 otpauth:// 链接后点击「保存到我的验证器」，即可获得多账户验证码与倒计时。
            </Alert>
          )}
          <p className="text-xs text-default-400">
            2FA 密钥属于高敏感信息；本工具不联网保存，也不会上传密钥。请勿在不受信任的公共设备上长期保存。
          </p>
        </CardBody>
      </Card>
    </div>
  );
}

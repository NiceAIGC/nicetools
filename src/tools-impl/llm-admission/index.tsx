import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  addToast,
  Button,
  Card,
  CardBody,
  Checkbox,
  Chip,
  Input,
  Select,
  SelectItem,
  Spinner,
  Tooltip,
} from "@heroui/react";

import {
  createRun,
  getDomainProfile,
  listDomainGroups,
  listSuites,
  type SuiteCase,
  type SuiteInfo,
} from "./api";
import type { BatchRetest } from "./api";
import ReportPage from "./components/ReportPage";
import OfficialKeySettings from "./OfficialKeySettings";
import {
  caseCategory,
  categoryLabel,
  levelNote,
  standardDisplayName,
  isK3Standard,
  statusLabel,
} from "./lib/report";

// 目标信息本地保存（含密钥，仅存本机浏览器），刷新/重开不丢。
const TARGET_KEY = "llm-admission:target";
const PRO_SUITE_PREFIX = "k3.1-pro-";
const ALL_SCOPES = "all";
const isGate = (cs: SuiteCase) => cs.group === "gate";
const isWrittenCase = (cs: SuiteCase) => cs.id === "M-51" || cs.id === "M-52";

function currentStandards(suites: SuiteInfo[]) {
  const latest = new Map<string, SuiteInfo>();
  for (const item of suites) {
    const family = isK3Standard(item.id) ? "k3" : item.id.startsWith(PRO_SUITE_PREFIX) ? "k3.1-pro" : item.id;
    latest.set(family, item);
  }
  return [...latest.values()];
}

interface SavedTarget {
  base_url: string;
  api_key: string;
  model: string;
}

function loadTarget(): SavedTarget {
  try {
    const saved = JSON.parse(localStorage.getItem(TARGET_KEY) ?? "{}");
    return { base_url: saved.base_url ?? "", api_key: saved.api_key ?? "", model: saved.model ?? "" };
  } catch {
    return { base_url: "", api_key: "", model: "" };
  }
}

function normalizeGateway(raw: string): string {
  const value = raw.trim();
  if (!value) return value;
  try {
    const u = new URL(value);
    const path = u.pathname.replace(/\/$/, "");
    const lower = path.toLowerCase();
    if (lower.endsWith("/chat/completions")) u.pathname = path.slice(0, -"/chat/completions".length);
    else if (!lower.endsWith("/v1") && !lower.endsWith("/v4") && !lower.endsWith("/openai")) u.pathname = `${path}/v1`;
    return u.toString().replace(/\/$/, "");
  } catch {
    return value.replace(/\/$/, "");
  }
}

function caseInScopes(cs: SuiteCase, scopes: ReadonlySet<string>): boolean {
  return scopes.size > 0 && (isGate(cs) || scopes.has(ALL_SCOPES) || scopes.has(cs.group) ||
    (scopes.has("video") && (cs.capability === "video" || cs.id.startsWith("GLM-V-"))) ||
    (scopes.has("image") && cs.id.startsWith("GLM-I-")));
}

function defaultCases(cases: SuiteCase[], scopes: ReadonlySet<string>): Set<string> {
  return new Set(cases.filter((cs) => !cs.disabled && !cs.default_skip && caseInScopes(cs, scopes)).map((cs) => cs.id));
}

function estimateMinutes(suite: SuiteInfo, planned: SuiteCase[]): string {
  let min = 0;
  let max = 0;
  for (const preset of suite.presets) {
    if (!preset.min_minutes || !preset.max_minutes) continue;
    const count = planned.filter((cs) => cs.group === preset.key).length;
    const reference = suite.cases.filter((cs) => cs.group === preset.key && !cs.default_skip && !isWrittenCase(cs)).length;
    if (!count || !reference) continue;
    min += preset.min_minutes * count / reference;
    max += preset.max_minutes * count / reference;
  }
  if (max === 0) return "—";
  const lower = Math.max(1, Math.floor(min));
  const upper = Math.ceil(max);
  return lower === upper ? `约 ${upper} 分钟` : `约 ${lower}–${upper} 分钟`;
}

export default function LlmAdmission() {
  const [suites, setSuites] = useState<SuiteInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<"new" | "reports">(() => {
    try { return new URLSearchParams(window.location.search).get("view") === "reports" ? "reports" : "new"; } catch { return "new"; }
  });
  const [reportStats, setReportStats] = useState({ runs: 0, active: 0 });
  const [knownModels, setKnownModels] = useState<{ name: string; count: number }[]>([]);
  const [showKey, setShowKey] = useState(false);

  const savedTarget = useState(loadTarget)[0];
  const [suiteId, setSuiteId] = useState("");
  const [baseURL, setBaseURL] = useState(savedTarget.base_url);
  const [apiKey, setAPIKey] = useState(savedTarget.api_key);
  const [model, setModel] = useState(savedTarget.model);
  const [domainNote, setDomainNote] = useState("");
  const [taskNote, setTaskNote] = useState("");
  const [detectedDomain, setDetectedDomain] = useState("");
  const [domainNoteDirty, setDomainNoteDirty] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const domainLookupSeq = useRef(0);
  const domainNoteDirtyRef = useRef(false);
  const [scopes, setScopes] = useState(() => new Set([ALL_SCOPES]));
  const [selectedCases, setSelectedCases] = useState<Set<string>>(new Set());
  const [caseQuery, setCaseQuery] = useState("");
  const [caseCategoryFilter, setCaseCategoryFilter] = useState("all");
  const [casesOpen, setCasesOpen] = useState(false);
  const [lastClicked, setLastClicked] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [batch, setBatch] = useState<BatchRetest | null>(null);
  const [declarations, setDeclarations] = useState<Record<string, boolean>>({});
  const [overrides, setOverrides] = useState<Record<string, "" | "skip" | "exempt">>({});
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const submittingRef = useRef(false);

  const lookupDomain = async (raw: string) => {
    const normalized = normalizeGateway(raw);
    if (!normalized) {
      setDetectedDomain("");
      setDomainNote("");
      setDomainNoteDirty(false);
      domainNoteDirtyRef.current = false;
      return;
    }
    const seq = ++domainLookupSeq.current;
    setProfileLoading(true);
    try {
      const profile = await getDomainProfile(normalized);
      if (seq !== domainLookupSeq.current) return;
      const changed = profile.domain !== detectedDomain;
      setDetectedDomain(profile.domain);
      // 同一域名下不覆盖用户正在编辑的内容；切换域名时带入新域名的备注。
      if (changed || !domainNoteDirtyRef.current) {
        setDomainNote(profile.note);
        setDomainNoteDirty(false);
        domainNoteDirtyRef.current = false;
      }
    } catch {
      // 自动带出失败不阻塞提交，用户仍可手动填写。
    } finally {
      if (seq === domainLookupSeq.current) setProfileLoading(false);
    }
  };

  useEffect(() => {
    listSuites()
      .then((list) => {
        setSuites(list);
        const current = currentStandards(list);
        if (current[0]) {
          setSuiteId(([...current].reverse().find((item) => item.default_model === savedTarget.model.trim()) ?? current[0]).id);
          setModel((m) => m || current[0].default_model);
        }
      })
      .catch((e) => addToast({ title: e.message, color: "danger" }))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (view === "reports") p.set("view", "reports");
      else p.delete("view");
      const next = `${window.location.pathname}${p.toString() ? `?${p}` : ""}`;
      window.history.replaceState(null, "", next);
    } catch {
      // URL 不可写时忽略
    }
  }, [view]);

  useEffect(() => {
    listDomainGroups()
      .then((res) => {
        const counts = new Map<string, number>();
        for (const group of res.groups) for (const run of group.runs) counts.set(run.model, (counts.get(run.model) ?? 0) + 1);
        setKnownModels([...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)));
      })
      .catch(() => {
        // 历史模型只做建议，不影响新建测试。
      });
  }, []);

  useEffect(() => {
    if (savedTarget.base_url) void lookupDomain(savedTarget.base_url);
    // 只在首次加载时带出已保存网关的域名备注。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = currentStandards(suites);
  const historicalSuite = batch && !current.some((s) => s.id === batch.run.suite)
    ? suites.find((s) => s.id === batch.run.suite)
    : undefined;
  const legacyRetest = !!historicalSuite;
  const standardChoices = historicalSuite ? [historicalSuite] : current;
  const suite = standardChoices.find((s) => s.id === suiteId) ?? standardChoices[0];
  const modelTooLong = Array.from(model).length > 64;
  const validModel = !!model.trim() && !modelTooLong;
  const groupRank = ["gate", "format", "cache", "latency"];
  const allCases = suite?.cases ?? [];
  const scopedCases = allCases.filter((cs) => caseInScopes(cs, scopes));
  const visibleCases = scopedCases
    .filter((c) => caseCategoryFilter === "all" || caseCategory(c) === caseCategoryFilter)
    .filter((c) => {
      const q = caseQuery.trim().toLowerCase();
      return !q || `${c.id} ${c.name} ${c.doc.purpose}`.toLowerCase().includes(q);
    })
    .sort((a, b) => groupRank.indexOf(a.group) - groupRank.indexOf(b.group));
  const defaultCaseIDs = defaultCases(allCases, scopes);
  const capabilityLabel = Object.fromEntries((suite?.capabilities ?? []).map((c) => [c.key, c.label]));

  useEffect(() => {
    if (!suite || batch) return;
    setSelectedCases(defaultCases(suite.cases, scopes));
    setLastClicked(null);
    // Scope changes reconcile selections in changeScopes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suite?.id, batch]);

  // 勾选即执行：能力用例的声明随勾选自动补齐，停用标记和管理员默认值之外不再有额外门槛。
  const isRunnable = (cs: SuiteCase) => isGate(cs) ? !!batch || !cs.default_mode : (
    !isWrittenCase(cs) && !(batch ? overrides[cs.id] : cs.default_mode)
  );
  const hasSelectedCases = scopedCases.some((cs) => !isGate(cs) && selectedCases.has(cs.id));
  const selectedScope = hasSelectedCases ? scopedCases.filter((cs) => isGate(cs) || selectedCases.has(cs.id)) : [];
  const runnableNonGate = selectedScope.some((cs) => !isGate(cs) && isRunnable(cs));
  const plannedCases = runnableNonGate ? selectedScope.filter(isRunnable) : [];
  const unplannedCases = selectedScope.filter((cs) => !plannedCases.includes(cs));
  const chosenCapabilities = (suite?.capabilities ?? []).filter((cap) => selectedScope.some((cs) =>
    cs.capability === cap.key && !cs.disabled && !(batch ? overrides[cs.id] : cs.default_mode)));
  const chosenPresets = (suite?.presets ?? []).filter((item) => scopes.has(item.key || ALL_SCOPES));
  const scopeLabel = chosenPresets.map((item) => item.label).join("、") || "未选择";
  const canEditCase = (cs: SuiteCase) => !isGate(cs) && (batch || !cs.disabled);
  const batchLabel = batch?.mode === "failed" ? "复测失败项" : batch?.mode === "selected" ? "复测选中项" : "完整复测";

  const beginRetest = (draft: BatchRetest) => {
    const targetSuite = suites.find((item) => item.id === draft.run.suite);
    if (!targetSuite) {
      addToast({ title: "原任务的测试标准已不可用", color: "warning" });
      return;
    }
    const ids = new Set(draft.ids);
    setUnavailable(draft.ids.filter((id) => !targetSuite.cases.some((cs) => cs.id === id)));
    setSuiteId(targetSuite.id);
    const originalScopes = new Set([draft.run.preset || ALL_SCOPES]);
    setScopes(targetSuite.cases.some((cs) => ids.has(cs.id) && !caseInScopes(cs, originalScopes)) ? new Set([ALL_SCOPES]) : originalScopes);
    setSelectedCases(new Set(targetSuite.cases.filter((cs) => isGate(cs) || ids.has(cs.id)).map((cs) => cs.id)));
    const parseConfig = (raw: string) => {
      try { return JSON.parse(raw) ?? {}; } catch { return {}; }
    };
    setDeclarations(parseConfig(draft.run.declarations));
    setOverrides(parseConfig(draft.run.case_overrides));
    setBaseURL(draft.run.base_url);
    setModel(draft.run.model);
    setAPIKey("");
    setTaskNote(draft.run.task_note ?? "");
    setCaseQuery("");
    setCaseCategoryFilter("all");
    setCasesOpen(false);
    setLastClicked(null);
    setBatch(draft);
    setView("new");
    void lookupDomain(draft.run.base_url);
  };

  const changeModel = (value: string) => {
    setModel(value);
    if (!batch && value !== model) setDeclarations({});
  };

  const changeScopes = (keys: Iterable<string | number>) => {
    const next = new Set(Array.from(keys, String));
    const shortcut = next.has(ALL_SCOPES) && !scopes.has(ALL_SCOPES);
    if (shortcut) {
      next.clear();
      next.add(ALL_SCOPES);
    } else if (next.size > 1) {
      next.delete(ALL_SCOPES);
    } else if (scopes.has(ALL_SCOPES) && next.size === 0) {
      return;
    }
    setScopes(next);
    if (next.size > 0 && !allCases.some((cs) => caseInScopes(cs, next) &&
      !isGate(cs) && !cs.disabled && !cs.default_skip)) setCasesOpen(true);
    setSelectedCases((previous) => shortcut
      ? defaultCases(allCases, next)
      : new Set(allCases.filter((cs) => caseInScopes(cs, next) && (
        caseInScopes(cs, scopes) ? previous.has(cs.id) : !cs.disabled && !cs.default_skip
      )).map((cs) => cs.id)));
    setLastClicked(null);
  };

  const toggleCase = (cs: SuiteCase, on: boolean) => {
    setSelectedCases((prev) => {
      const next = new Set(prev);
      if (on) next.add(cs.id);
      else next.delete(cs.id);
      return next;
    });
    setLastClicked(cs.id);
  };

  const selectAll = () => {
    setSelectedCases((prev) => {
      const next = new Set(prev);
      for (const c of visibleCases) if (canEditCase(c)) next.add(c.id);
      return next;
    });
    setLastClicked(null);
  };
  const selectNone = () => {
    setSelectedCases((prev) => {
      const next = new Set(prev);
      for (const c of visibleCases) if (canEditCase(c)) next.delete(c.id);
      return next;
    });
    setLastClicked(null);
  };
  const invertSelection = () => {
    setSelectedCases((prev) => {
      const next = new Set(prev);
      for (const c of visibleCases) {
        if (!canEditCase(c)) continue;
        if (next.has(c.id)) next.delete(c.id);
        else next.add(c.id);
      }
      return next;
    });
    setLastClicked(null);
  };
  const resetDefault = () => {
    setSelectedCases(new Set(defaultCaseIDs));
    setLastClicked(null);
  };

  const applyRange = (cs: SuiteCase, on: boolean) => {
    if (!lastClicked) {
      toggleCase(cs, on);
      return;
    }
    const ids = visibleCases.filter(canEditCase).map((c) => c.id);
    const from = ids.indexOf(lastClicked);
    const to = ids.indexOf(cs.id);
    if (from < 0 || to < 0) {
      toggleCase(cs, on);
      return;
    }
    const [start, end] = from < to ? [from, to] : [to, from];
    const next = new Set(selectedCases);
    for (let i = start; i <= end; i++) {
      if (on) next.add(ids[i]);
      else next.delete(ids[i]);
    }
    setSelectedCases(next);
    setLastClicked(cs.id);
  };

  const handleRowClick = (e: MouseEvent, cs: SuiteCase) => {
    if (!canEditCase(cs)) return;
    if ((e.target as HTMLElement).closest("[data-case-checkbox]")) return;
    const on = !selectedCases.has(cs.id);
    if (e.shiftKey) applyRange(cs, on);
    else toggleCase(cs, on);
  };

  const submit = async () => {
    if (!suite || submittingRef.current || !validModel || !runnableNonGate) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const run = await createRun({
        base_url: baseURL,
        api_key: apiKey,
        model,
        suite: suite.id,
        preset: chosenPresets.length === 1 ? chosenPresets[0].key : "",
        declarations,
        explicit_capabilities: !batch,
        case_overrides: batch ? Object.fromEntries(selectedScope.flatMap((cs) => {
          const mode = overrides[cs.id];
          return !isGate(cs) && mode ? [[cs.id, mode] as const] : [];
        })) : {},
        source_run_id: batch?.run.id,
        channel: batch?.run.channel,
        case_ids: selectedScope.map((cs) => cs.id),
        task_note: taskNote.trim(),
        domain_note: domainNote.trim(),
        domain_note_dirty: domainNoteDirty,
      });
      localStorage.setItem(TARGET_KEY, JSON.stringify({ base_url: baseURL, api_key: apiKey, model }));
      setBatch(null);
      setTaskNote("");
      setDomainNoteDirty(false);
      domainNoteDirtyRef.current = false;
      addToast({ title: `测试已提交 · ${statusLabel[run.status]}` });
      setView("reports");
    } catch (e) {
      addToast({ title: (e as Error).message, color: "danger" });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (loading) return <div className="flex justify-center py-16"><Spinner /></div>;
  if (!suite) return <p className="py-16 text-center text-sm text-default-500">没有可用的测试标准</p>;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h2 className="text-xl font-semibold">大模型准入测试</h2>
          <p className="mt-1 text-xs text-default-400">{standardDisplayName(suite.id, suite.name)} · 按分组执行，失败不终止，最终汇总裁决</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <OfficialKeySettings />
          <div className="inline-flex rounded-full border border-default-200 bg-default-50 p-1">
          <Button size="sm" radius="full" variant={view === "new" ? "solid" : "light"} color={view === "new" ? "primary" : "default"} onPress={() => setView("new")}>提交测试</Button>
          <Button size="sm" radius="full" variant={view === "reports" ? "solid" : "light"} color={view === "reports" ? "primary" : "default"} onPress={() => setView("reports")}>
            测试报告{reportStats.runs > 0 ? ` (${reportStats.runs})` : ""}
          </Button>
          </div>
        </div>
      </div>

      {view === "new" ? (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <Card shadow="none" className="border border-default-200">
            <CardBody className="gap-4">
              <div>
                <h3 className="text-lg font-semibold">测试目标</h3>
                <p className="mt-1 text-xs text-default-400">网关地址与模型进入报告；密钥只存本机浏览器。</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="网关地址" placeholder="https://api.example.com/v1" value={baseURL} onValueChange={(value) => {
                  setBaseURL(value);
                  if (!batch && normalizeGateway(value) !== normalizeGateway(baseURL)) setDeclarations({});
                }} onBlur={() => {
                  const next = normalizeGateway(baseURL);
                  setBaseURL(next);
                  void lookupDomain(next);
                }} isRequired />
                <Input
                  label="密钥"
                  type={showKey ? "text" : "password"}
                  placeholder="sk-…（仅存本机浏览器）"
                  value={apiKey}
                  onValueChange={setAPIKey}
                  isRequired
                  endContent={
                    <button
                      type="button"
                      aria-label={showKey ? "隐藏密钥" : "显示密钥"}
                      className="text-xs text-default-400 hover:text-default-600"
                      onClick={() => setShowKey((v) => !v)}
                    >
                      {showKey ? "隐藏" : "显示"}
                    </button>
                  }
                />
                <div>
                  <Input
                    label="模型名称"
                    list="known-models"
                    value={model}
                    onValueChange={changeModel}
                    description={knownModels.length ? "可直接输入或选择历史模型，名称会原样发送" : "填写供应商提供的模型名称，名称会原样发送"}
                    isInvalid={modelTooLong}
                    errorMessage="模型名称不能超过 64 个字符"
                    isRequired
                  />
                  <datalist id="known-models">
                    {knownModels.map((item) => <option key={item.name} value={item.name}>{`${item.name}（${item.count} 次）`}</option>)}
                  </datalist>
                </div>
                <Select label="测试标准" description={legacyRetest ? "复测沿用原任务标准" : "所选标准决定测试用例与判据"} isDisabled={legacyRetest} selectedKeys={[suite.id]} onChange={(e) => {
                  const next = standardChoices.find((s) => s.id === e.target.value);
                  if (!next) return;
                  setSuiteId(next.id);
                  setDeclarations({});
                  if (batch) {
                    setSelectedCases(defaultCases(next.cases, scopes));
                    setOverrides({});
                    setUnavailable([]);
                    setLastClicked(null);
                  }
                }}>
                  {standardChoices.map((s) => <SelectItem key={s.id}>{standardDisplayName(s.id, s.name)}</SelectItem>)}
                </Select>
                <Select label="测试范围" placeholder="选择测试范围" selectionMode="multiple" selectedKeys={scopes}
                  listboxProps={{escapeKeyBehavior: "none"}}
                  onSelectionChange={(keys) => changeScopes(keys === "all" ? [ALL_SCOPES] : keys)}
                  renderValue={(items) => <span className="block truncate">{items.map((item) => item.textValue).join("、")}</span>}>
                  {suite.presets.map((p) => <SelectItem key={p.key || ALL_SCOPES} description={p.hint}>{p.label}</SelectItem>)}
                </Select>
              </div>

              <div className="rounded-large border border-default-200">
                <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => setCasesOpen((v) => !v)} aria-expanded={casesOpen}>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">用例范围</p>
                    <p className="text-xs text-default-400">已选 {selectedScope.length} 项 · 计划执行 {plannedCases.length} 项</p>
                  </div>
                  <Chip size="sm" variant="flat">{casesOpen ? "收起" : "展开"}</Chip>
                </button>
                {casesOpen && (
                  <div className="border-t border-default-200">
                    <div className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:flex-wrap sm:items-center">
                      <Input size="sm" className="w-full sm:w-64" placeholder="搜索用例 ID / 名称 / 说明" value={caseQuery} onValueChange={setCaseQuery} isClearable />
                      <Select aria-label="用例类别" size="sm" className="w-full sm:w-36" selectedKeys={[caseCategoryFilter]} onChange={(e) => setCaseCategoryFilter(e.target.value)}>
                        <SelectItem key="all">全部类别</SelectItem>
                        <SelectItem key="video">视频</SelectItem>
                        <SelectItem key="image">图片</SelectItem>
                        <SelectItem key="latency">延迟</SelectItem>
                        <SelectItem key="cache">缓存</SelectItem>
                        <SelectItem key="format">格式</SelectItem>
                        <SelectItem key="gate">闸门</SelectItem>
                      </Select>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="flat" onPress={selectAll}>全选</Button>
                        <Button size="sm" variant="flat" onPress={selectNone}>全不选</Button>
                        <Button size="sm" variant="flat" onPress={invertSelection}>反选</Button>
                        <Button size="sm" variant="light" onPress={resetDefault}>恢复默认</Button>
                      </div>
                    </div>
                    <p className="px-3 pb-2 text-xs text-default-400">批量操作仅影响当前筛选结果。选中用例时自动包含前置闸门；勾选的能力用例按声明支持执行，书面回填项不发送请求。</p>
                    <div className="max-h-[60vh] overflow-y-auto">
                      {visibleCases.length === 0 && <p className="px-4 py-8 text-center text-sm text-default-400">没有匹配的用例</p>}
                      {visibleCases.map((cs) => {
                        const checked = isGate(cs) ? hasSelectedCases : selectedCases.has(cs.id);
                        return (
                          <div key={cs.id} data-case-id={cs.id} className={`flex cursor-pointer items-start gap-3 border-b border-default-100 px-3 py-3 last:border-0 hover:bg-default-50 sm:px-4 ${checked ? "bg-default-50/60" : ""}`} onClick={(e) => handleRowClick(e, cs)}>
                            <span data-case-checkbox className="pt-0.5" onClick={(e) => e.stopPropagation()}>
                              <Checkbox aria-label={`${cs.name} 测试`} isSelected={checked} isDisabled={!canEditCase(cs)} onValueChange={(on) => toggleCase(cs, on)} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs text-default-400">{cs.id}</span>
                                <span className="min-w-0 max-w-full truncate text-sm font-medium sm:max-w-[26rem]">{cs.name}</span>
                                <Chip size="sm" variant="flat">{categoryLabel[caseCategory(cs)]}</Chip>
                                <Chip size="sm" variant="bordered" color={cs.level === "P0" ? "danger" : cs.level === "P1" || cs.level === "required" ? "default" : "warning"}>
                                  {cs.level === "gate" ? "闸门" : levelNote[cs.level] ?? cs.level}
                                </Chip>
                                {cs.default_skip && <Chip size="sm" color="warning" variant="flat">可选/长耗时</Chip>}
                                {cs.capability && <Chip size="sm" variant="flat">能力：{capabilityLabel[cs.capability] ?? cs.capability}</Chip>}
                                {!batch && cs.disabled && <Chip size="sm" variant="flat">当前标准已停用</Chip>}
                                {!batch && cs.default_mode && <Chip size="sm" variant="flat">{cs.default_mode === "skip" ? "管理员设置跳过" : "管理员设置豁免"}</Chip>}
                              </div>
                              <p className="mt-1 line-clamp-2 text-xs text-default-400">{cs.doc.purpose}</p>
                              {batch && checked && !isGate(cs) && !["M-51", "M-52"].includes(cs.id) &&
                                <div data-case-checkbox className="mt-2 max-w-40">
                                  <Select size="sm" aria-label={`${cs.id} 执行方式`} selectedKeys={[overrides[cs.id] || "execute"]} onChange={(event) => {
                                    const mode = event.target.value;
                                    if (mode === "execute" || mode === "skip" || mode === "exempt") setOverrides((previous) => ({...previous, [cs.id]: mode === "execute" ? "" : mode}));
                                  }}>
                                    <SelectItem key="execute">计划执行</SelectItem>
                                    <SelectItem key="skip">跳过</SelectItem>
                                    <SelectItem key="exempt">豁免</SelectItem>
                                  </Select>
                                </div>}
                              {checked && isWrittenCase(cs) && <p className="mt-1 text-xs text-default-600">书面回填项：不发送请求。报告记为未执行，仍保留在本次勾选范围内。</p>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </CardBody>
          </Card>

          <div className="flex h-fit flex-col gap-3 rounded-large border border-default-200 bg-default-50/60 p-4 xl:sticky xl:top-20">
            <h3 className="text-sm font-semibold">提交摘要</h3>
            {batch && <div className="space-y-2 rounded-medium border border-default-200 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{batchLabel}</span>
                <Button size="sm" variant="light" onPress={() => {setBatch(null); setView("reports");}}>取消复测</Button>
              </div>
              <p className="break-all text-xs text-default-600">原任务 {batch.run.id}</p>
              {unavailable.length > 0 && <p className="text-xs text-warning">当前标准无此用例：{unavailable.join("、")}</p>}
              <p className="text-xs text-default-600">请重新填写待测网关的 Key。结果仅适用于本次复测范围。</p>
              <Button size="sm" variant="flat" onPress={() => setCasesOpen((open) => !open)}>{casesOpen ? "收起用例" : "检查并调整用例"}</Button>
            </div>}
            <div className="flex flex-col gap-1 text-sm">
              <div className="flex justify-between gap-3"><span className="text-default-400">域名</span><span className="truncate text-right font-mono">{detectedDomain || (() => { try { return new URL(baseURL).host || "—"; } catch { return "—"; } })()}</span></div>
              <div className="flex justify-between gap-3"><span className="text-default-400">模型</span><span className="truncate text-right">{model || "—"}</span></div>
              <div className="flex justify-between gap-3"><span className="shrink-0 text-default-400">范围</span><span className="text-right">{scopeLabel}</span></div>
              <div className="flex justify-between gap-3"><span className="text-default-400">用例</span><span className="tabular-nums">已选 {selectedScope.length} · 计划执行 {plannedCases.length} 项</span></div>
              <div className="flex justify-between gap-3">
                <span className="flex items-center gap-1 text-default-400">
                  预计耗时
                  <Tooltip content="按用例分组粗估，不含排队。长用例可能耗时更久。">
                    <button type="button" aria-label="预计耗时说明" className="inline-grid size-4 place-items-center rounded-full border border-default-300 text-[10px] text-default-600">?</button>
                  </Tooltip>
                </span>
                <span className="tabular-nums">{estimateMinutes(suite, plannedCases)}</span>
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1 text-sm">
                <label id="admission-domain-note-label" htmlFor="admission-domain-note">域名备注</label>
                <Tooltip content="同一域名下的任务共享此备注，清空后提交可移除备注。">
                  <button type="button" aria-label="域名备注共享规则" className="inline-grid size-4 place-items-center rounded-full border border-default-300 text-[10px] text-default-600">?</button>
                </Tooltip>
              </div>
              <Input id="admission-domain-note" aria-labelledby="admission-domain-note-label" size="sm" maxLength={120}
                placeholder="供应商 A" value={domainNote}
                onValueChange={(value) => { setDomainNote(value); setDomainNoteDirty(true); domainNoteDirtyRef.current = true; }}
                description={profileLoading ? "正在读取域名备注…" : undefined} />
            </div>
            <div className="space-y-1">
              <label id="admission-task-note-label" htmlFor="admission-task-note" className="block text-sm">任务备注</label>
              <Input id="admission-task-note" aria-labelledby="admission-task-note-label" size="sm" maxLength={120}
                placeholder="视频复测" value={taskNote} onValueChange={setTaskNote} />
            </div>
            {chosenCapabilities.length > 0 &&
              <details><summary className="cursor-pointer text-xs">确认模型支持的能力</summary>
                <div className="mt-2 grid gap-2">
                  {chosenCapabilities.map((cap) =>
                    <Checkbox key={cap.key} size="sm" isSelected={!!declarations[cap.key]} onValueChange={(on) => setDeclarations((previous) => ({...previous, [cap.key]: on}))}>{cap.label}</Checkbox>
                  )}
                </div>
              </details>}
            {unplannedCases.length > 0 && (
              <details className="text-xs text-default-600">
                <summary className="cursor-pointer">未计划执行 {unplannedCases.length} 项</summary>
                <ul className="mt-2 max-h-36 list-disc space-y-1 overflow-y-auto pl-4">
                  {unplannedCases.map((cs) => {
                    const mode = batch ? overrides[cs.id] : cs.default_mode;
                    const reason = isWrittenCase(cs) ? "书面回填，不发送请求"
                      : isRunnable(cs) ? "没有可执行的非闸门用例"
                      : `${batch ? "复测设置" : "管理员设置"}${mode === "exempt" ? "豁免" : "跳过"}`;
                    return <li key={cs.id}>{cs.id} {cs.name} · {reason}</li>;
                  })}
                </ul>
              </details>
            )}
            {!runnableNonGate && <p className="text-xs text-default-500">请选择至少一个可执行的非闸门用例。</p>}
            <Button color="primary" isLoading={submitting} isDisabled={!baseURL || !apiKey || !validModel || !runnableNonGate} onPress={submit}>{batch ? "提交复测" : "开始测试"}</Button>
          </div>
        </div>
      ) : (
        <ReportPage suites={suites} onStats={setReportStats} onRetest={beginRetest} />
      )}
    </div>
  );
}

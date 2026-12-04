import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  addToast,
  Button,
  Checkbox,
  Chip,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  Input,
  Select,
  SelectItem,
  Spinner,
} from "@heroui/react";

import {
  abortRun,
  exportFailedEvidence,
  exportCustomUrl,
  exportRun,
  listCaseAttempts,
  pauseRun,
  recheckCase,
  resumeRun,
  runDetail,
  type CaseAttemptBundle,
  type CaseRow,
  type BatchRetest,
  type ExportDetail,
  type ExportFormat,
  type ExportType,
  type Run,
} from "../api";
import OfficialComparison from "../OfficialComparison";
import GLMBatchComparison from "../GLMBatchComparison";
import EvidenceDetail from "../EvidenceDetail";
import {
  caseLabel,
  displayTime,
  gradeColor,
  gradeOf,
  hostOf,
  levelNote,
  statusColor,
  statusLabel,
  standardDisplayName,
} from "../lib/report";

export default function RunDetailDrawer({
  run,
  onClose,
  onChanged,
  onRetest,
}: {
  run: Run | null;
  onClose: () => void;
  onChanged: () => void;
  onRetest: (draft: BatchRetest) => void;
}) {
  const [detail, setDetail] = useState<{ run: Run; cases: CaseRow[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [caseQuery, setCaseQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [toolbarPanel, setToolbarPanel] = useState<"export" | "retest" | "info" | "glm-batch" | null>(null);
  const [exportDetail, setExportDetail] = useState<ExportDetail>("brief");
  const [exportType, setExportType] = useState<ExportType>("masked");
  const [exportFormat, setExportFormat] = useState<ExportFormat>("pdf");
  const [watermark, setWatermark] = useState(true);
  const [comparisonCase, setComparisonCase] = useState("");
  const [rechecking, setRechecking] = useState("");
  const [includeGates, setIncludeGates] = useState(false);
  const [attemptBundles, setAttemptBundles] = useState<CaseAttemptBundle[]>([]);
  const [sourceMap, setSourceMap] = useState<Record<string, string>>({});
  const [excludedFromExport, setExcludedFromExport] = useState<Set<string>>(new Set());
  // 用例列表独立滚动；运行中自动跟随当前用例，用户手动滚动后停止跟随，重新打开任务时恢复。
  const listRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const exportRows = detail?.cases ?? [];
  const exportCaseIds = exportRows.filter((row) => !excludedFromExport.has(row.case_id)).map((row) => row.case_id);
  const attemptsByCase = new Map(attemptBundles.map((bundle) => [bundle.case_id, bundle.attempts ?? []]));
  const preserveVideoReport = detail?.run.suite.startsWith("k3.1-pro-v2");

  const refresh = useCallback(async (id: string, showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      setDetail(await runDetail(id));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setExpanded(new Set());
    setCaseQuery("");
    setOnlyFailed(false);
    setToolbarPanel(null);
    setPicked(new Set());
    setRechecking("");
    setComparisonCase("");
    setAttemptBundles([]);
    setSourceMap({});
    setExcludedFromExport(new Set());
    followRef.current = true;
    programmaticScrollRef.current = false;
    if (!run) {
      setDetail(null);
      return;
    }
    setDetail(null);
    refresh(run.id, true);
    listCaseAttempts(run.id).then((res) => setAttemptBundles(res.cases ?? [])).catch(() => {});
  }, [run, refresh]);

  useEffect(() => {
    if (!run || !["queued", "running", "pausing"].includes(run.status)) return;
    const timer = setInterval(() => refresh(run.id), 3000);
    return () => clearInterval(timer);
  }, [run, refresh]);

  useEffect(() => {
    if (!rechecking || !detail) return;
    const timer = setInterval(() => {
      refresh(detail.run.id);
      listCaseAttempts(detail.run.id).then((res) => setAttemptBundles(res.cases ?? [])).catch(() => {});
      onChanged();
    }, 2500);
    return () => clearInterval(timer);
  }, [rechecking, detail?.run.id, refresh, onChanged]);

  const draftRetest = (mode: BatchRetest["mode"]) => {
    if (!detail) return;
    const ids = detail.cases.filter((row) =>
      mode === "failed" ? row.status === "failed" :
      mode === "selected" ? picked.has(row.case_id) : true
    ).map((row) => row.case_id);
    if (ids.length) onRetest({run: detail.run, ids, mode});
  };
  const startRecheck = async (caseID: string) => {
    if (!detail) return;
    setRechecking(caseID);
    try {
      await recheckCase(detail.run.id, caseID, includeGates);
      addToast({ title: "已开始复测此细则" });
      setTimeout(() => {
        if (!detail) return;
        refresh(detail.run.id);
        listCaseAttempts(detail.run.id).then((res) => setAttemptBundles(res.cases ?? [])).catch(() => {});
        onChanged();
      }, 1200);
      setTimeout(() => setRechecking(""), 120000);
    } catch (e) {
      setRechecking("");
      addToast({ title: (e as Error).message, color: "danger" });
    }
  };

  const act = async (fn: (id: string) => Promise<unknown>, id: string, message: string) => {
    try {
      await fn(id);
      addToast({ title: message });
      await refresh(id);
      onChanged();
    } catch (e) {
      addToast({ title: (e as Error).message, color: "danger" });
    }
  };

  const cases = useMemo(() => {
    if (!detail) return [];
    const q = caseQuery.trim().toLowerCase();
    return detail.cases.filter((row) => {
      if (onlyFailed && (row.score_status ?? row.status) !== "failed") return false;
      if (!q) return true;
      return `${row.case_id} ${row.name} ${row.summary}`.toLowerCase().includes(q);
    });
  }, [detail, caseQuery, onlyFailed]);

  // 运行中把当前用例滚入可见区域；用户手动滚动列表后不再跟随。
  useEffect(() => {
    const list = listRef.current;
    if (!list || !followRef.current) return;
    const current = cases.find((row) => row.status === "running");
    if (!current) return;
    const frame = requestAnimationFrame(() => {
      const row = list.querySelector<HTMLElement>(`[data-case-id="${CSS.escape(current.case_id)}"]`);
      if (!row) return;
      const box = list.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      const margin = 8;
      const inner = list.clientHeight - margin * 2;
      const visible = rect.height > inner
        ? rect.top >= box.top + margin && rect.top < box.bottom - margin
        : rect.top >= box.top + margin && rect.bottom <= box.bottom - margin;
      if (visible) return;
      const offset = rect.height > inner ? margin : Math.max(margin, Math.round((inner - rect.height) * 0.3));
      programmaticScrollRef.current = true;
      list.scrollTop = list.scrollTop + (rect.top - box.top) - offset;
      requestAnimationFrame(() => requestAnimationFrame(() => { programmaticScrollRef.current = false; }));
    });
    return () => cancelAnimationFrame(frame);
  }, [cases]);

  const onListScroll = () => {
    if (programmaticScrollRef.current) return;
    followRef.current = false;
  };

  const failed = detail?.cases.filter((row) => (row.score_status ?? row.status) === "failed").length ?? 0;
  const summaryRun = detail?.run ?? run;
  const quality = detail?.run.quality;
  const terminal = !!detail && ["succeeded", "failed", "aborted"].includes(detail.run.status);
  const pending = quality?.inconclusive ?? 0;
  const other = quality ? quality.observation + quality.unexecuted + quality.exempt : undefined;
  const togglePanel = (panel: "export" | "retest" | "info" | "glm-batch") => setToolbarPanel((current) => current === panel ? null : panel);
  return (
    <Drawer isOpen={!!run} onOpenChange={(open) => { if (!open) onClose(); }} placement="right" size="5xl" hideCloseButton scrollBehavior="inside" classNames={{ base: "w-full sm:max-w-[clamp(36rem,64vw,54rem)]", body: "gap-2 px-4 pb-3 pt-3 sm:px-6" }}>
      <DrawerContent>
        {(close) => (
          <>
            <DrawerHeader className="flex flex-col gap-3 border-b border-default-200 px-4 py-3 sm:px-6">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="break-all text-base font-semibold sm:text-lg">{summaryRun ? hostOf(summaryRun.base_url) : "任务详情"}</h2>
                  {summaryRun && <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="break-all font-mono text-xs text-default-600">{summaryRun.model}</span>
                    <Chip size="sm" variant="flat" color={statusColor[summaryRun.status]} className="h-5 text-xs">{statusLabel[summaryRun.status]}</Chip>
                  </div>}
                </div>
                <Button size="sm" variant="light" className="shrink-0" onPress={close}>关闭</Button>
              </div>
              {detail && <>
                <div className="grid grid-cols-4 gap-y-2 text-sm sm:grid-cols-[minmax(11rem,1.4fr)_repeat(4,minmax(0,1fr))] sm:divide-x sm:divide-default-200">
                  <div className="col-span-4 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 sm:col-span-1 sm:pr-3">
                    <Chip size="sm" variant="flat" color={quality?.limitation ? "warning" : gradeColor(gradeOf(detail.run))}>
                      {quality?.a_plus_withheld ? "暂不授予 A+" : detail.run.assessed ? "评级 " + gradeOf(detail.run) : "暂无评级"}
                    </Chip>
                    {detail.run.assessed ? <span className="font-medium tabular-nums">达标率 {detail.run.pass_rate?.toFixed(1)}%</span> : null}
                    {quality?.scope && <span className="text-xs text-default-600">{quality.scope}</span>}
                  </div>
                  <dl className="contents">
                    <div className="sm:pl-4"><dt className="text-xs text-default-600">通过</dt><dd className="font-semibold tabular-nums text-success-700">{detail.run.passed ?? "—"}</dd></div>
                    <div className="sm:pl-4"><dt className="text-xs text-default-600">失败</dt><dd className="font-semibold tabular-nums text-danger-700">{detail.run.failed ?? "—"}</dd></div>
                    <div className="sm:pl-4"><dt className="text-xs text-default-600">待核实</dt><dd className="font-semibold tabular-nums">{quality ? pending : "—"}</dd></div>
                    <div className="sm:pl-4"><dt className="text-xs text-default-600">其他</dt><dd className="font-semibold tabular-nums">{other ?? "—"}</dd></div>
                  </dl>
                </div>
                {!terminal || detail.run.status === "aborted" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.run.status === "running" && <Button size="sm" variant="flat" color="warning" onPress={() => act(pauseRun, detail.run.id, "已请求暂停")}>暂停</Button>}
                    {["paused", "aborted"].includes(detail.run.status) && <Button size="sm" color="primary" variant="flat" onPress={() => act(resumeRun, detail.run.id, "已继续")}>继续跑</Button>}
                    {["queued", "running", "pausing", "paused"].includes(detail.run.status) && (
                      <Button size="sm" variant="flat" color="danger" onPress={() => act(abortRun, detail.run.id, detail.run.status === "queued" ? "已取消排队" : "已终止")}>
                        {detail.run.status === "queued" ? "取消排队" : "终止"}
                      </Button>
                    )}
                    {!terminal && <span className="text-xs tabular-nums text-default-600">进度 {detail.run.done_cases}/{detail.run.total_cases} 项</span>}
                  </div>
                ) : null}
              </>}
            </DrawerHeader>
            <DrawerBody>
              {loading && !detail && <div className="flex items-center gap-2 py-8 text-sm text-default-500"><Spinner size="sm" /> 正在加载任务详情…</div>}
              {error && <p className="rounded-medium bg-danger/10 p-3 text-sm text-danger">{error}</p>}
              {detail && (
                <>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Input size="sm" className="w-full sm:min-w-44 sm:flex-1" aria-label="筛选用例" placeholder="筛选用例（ID、名称或说明）" value={caseQuery} onValueChange={setCaseQuery} isClearable />
                    <Button size="sm" variant={onlyFailed ? "solid" : "flat"} color={onlyFailed ? "danger" : "default"} aria-pressed={onlyFailed} onPress={() => setOnlyFailed((v) => !v)}>
                      仅看失败{failed ? ` ${failed}` : ""}
                    </Button>
                    {terminal && <Button size="sm" variant="light" aria-expanded={toolbarPanel === "retest"} onPress={() => togglePanel("retest")}>
                      批量复测{picked.size ? `（${picked.size}）` : ""}
                    </Button>}
                    {terminal && detail.run.suite === "glm-5.4-v1" && <Button size="sm" variant="light" aria-expanded={toolbarPanel === "glm-batch"} onPress={() => togglePanel("glm-batch")}>批量对照</Button>}
                    <Button size="sm" variant="light" aria-expanded={toolbarPanel === "export"} onPress={() => togglePanel("export")}>导出报告</Button>
                    <Button size="sm" variant="light" aria-expanded={toolbarPanel === "info"} onPress={() => togglePanel("info")}>任务信息</Button>
                  </div>
                  {toolbarPanel === "glm-batch" && terminal && detail.run.suite === "glm-5.4-v1" && <GLMBatchComparison key={detail.run.id} runID={detail.run.id} />}
                  {toolbarPanel === "info" && (
                    <div className="shrink-0 space-y-1 rounded-medium border border-default-200 px-3 py-2 text-xs leading-relaxed text-default-600">
                      <p>任务 ID <span className="select-all font-mono">{detail.run.id}</span> · {displayTime(detail.run.created_at)}</p>
                      <p>测试标准 {standardDisplayName(detail.run.suite, detail.run.suite_name)}{detail.run.source_run_id && ` · 原任务 ${detail.run.source_run_id}`}</p>
                      {detail.run.task_note && <p>任务备注 {detail.run.task_note}</p>}
                      {detail.run.stop_reason && <p>结束原因 {detail.run.stop_reason}</p>}
                      {quality && <>
                        <p>勾选 {quality.selection.total} · 自动闸门 {quality.gates.total} · 实际执行 {quality.selection.executed + quality.gates.executed} · 已判定 {detail.run.assessed ?? 0}/{quality.scope_total}</p>
                        <p>其他状态 · 仅诊断 {quality.observation} · 未执行 {quality.unexecuted} · 豁免 {quality.exempt}</p>
                        {quality.limitation && <p className="text-warning-700">{quality.limitation}</p>}
                        {!!quality.critical_failures?.length && <p className="text-danger-700">必过项失败 {quality.critical_failures.length} 项</p>}
                        {!!quality.performance_failures?.length && <p className="text-danger-700">性能不达标 {quality.performance_failures.length} 项</p>}
                        {!!quality.benchmark_request_failures?.length && <p className="text-danger-700">性能校准请求失败 {quality.benchmark_request_failures.length} 项</p>}
                        {!!quality.cache_failures?.length && <p className="text-danger-700">缓存未达标 {quality.cache_failures.length} 项</p>}
                        {!!quality.low_cache_observations?.length && <p>性能档缓存命中偏低 {quality.low_cache_observations.length} 项</p>}
                        {quality.historical_review && <p>历史只读复核 · 原评级 {quality.original_grade}</p>}
                      </>}
                    </div>
                  )}
                  {toolbarPanel === "retest" && terminal && (
                    <div className="flex shrink-0 flex-wrap gap-2 rounded-medium border border-default-200 px-3 py-2">
                      <Button size="sm" color="primary" variant="flat" isDisabled={!failed} onPress={() => draftRetest("failed")}>复测失败项{failed ? `（${failed}）` : ""}</Button>
                      <Button size="sm" variant="flat" isDisabled={!picked.size} onPress={() => draftRetest("selected")}>复测选中项{picked.size ? `（${picked.size}）` : ""}</Button>
                      <Button size="sm" variant="flat" onPress={() => draftRetest("complete")}>完整复测</Button>
                    </div>
                  )}
                  {toolbarPanel === "export" && (
                    <div className="shrink-0 rounded-medium border border-default-200 px-3 py-2">
                      <div className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[110px_100px_90px_90px_auto]">
                        <Select aria-label="内容" size="sm" selectedKeys={[exportDetail]} onChange={(e) => setExportDetail(e.target.value as ExportDetail)}>
                          <SelectItem key="brief">精简版</SelectItem>
                          <SelectItem key="full">详细版</SelectItem>
                        </Select>
                        <Select aria-label="脱敏" size="sm" selectedKeys={[exportType]} onChange={(e) => setExportType(e.target.value as ExportType)}>
                          <SelectItem key="masked">脱敏</SelectItem>
                          <SelectItem key="full">不脱敏</SelectItem>
                        </Select>
                        <Select aria-label="格式" size="sm" selectedKeys={[exportFormat]} onChange={(e) => setExportFormat(e.target.value as ExportFormat)}>
                          <SelectItem key="pdf">PDF</SelectItem>
                          <SelectItem key="md">MD</SelectItem>
                          <SelectItem key="json">JSON</SelectItem>
                        </Select>
                        <Select aria-label="水印" size="sm" selectedKeys={[watermark ? "on" : "off"]} onChange={(e) => setWatermark(e.target.value === "on")}>
                          <SelectItem key="on">带水印</SelectItem>
                          <SelectItem key="off">无水印</SelectItem>
                        </Select>
                        <Button size="sm" color="primary" variant="flat" onPress={() => exportRun(detail.run.id, exportType, exportFormat, exportDetail, undefined, undefined, watermark)}>导出</Button>
                      </div>
                    <details className="mt-2 border-t border-default-100 pt-2">
                    <summary className="cursor-pointer text-sm font-medium text-primary">按细则选择历史结果导出</summary>
                    <p className="mt-2 text-xs text-default-500">勾选要导出的用例，并选择每项使用的结果版本。</p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <Checkbox
                        size="sm"
                        isDisabled={exportRows.length === 0}
                        isSelected={exportRows.length > 0 && exportCaseIds.length === exportRows.length}
                        isIndeterminate={exportCaseIds.length > 0 && exportCaseIds.length < exportRows.length}
                        onValueChange={(on) => setExcludedFromExport(new Set(on ? [] : exportRows.map((row) => row.case_id)))}
                      >
                        全选
                      </Checkbox>
                      <span className="text-xs text-default-500">已选 {exportCaseIds.length} 项</span>
                    </div>
                    <div className="mt-2 max-h-64 overflow-y-auto">
                      {exportRows.map((row) => {
                        const id = row.case_id;
                        const attempts = attemptsByCase.get(id) ?? [];
                        const currentLabel = preserveVideoReport && id === "M-30" ? "原报告" : "当前最新";
                        const included = !excludedFromExport.has(id);
                        return (
                          <div key={id} className="flex flex-wrap items-center gap-2 border-b border-default-100 py-1.5 last:border-0">
                            <Checkbox
                              aria-label={`导出 ${id}`}
                              size="sm"
                              isSelected={included}
                              onValueChange={(on) => setExcludedFromExport((prev) => {
                                const next = new Set(prev);
                                if (on) next.delete(id); else next.add(id);
                                return next;
                              })}
                            >
                              <span className="font-mono text-xs">{id}</span>
                            </Checkbox>
                            <span className="min-w-0 flex-1 truncate text-xs">{row.name}</span>
                            <Select
                              aria-label={`${id} 结果版本`}
                              size="sm"
                              className="w-52 max-w-full"
                              isDisabled={!included}
                              selectedKeys={[sourceMap[id] || "current"]}
                              onChange={(e) => setSourceMap((prev) => ({ ...prev, [id]: e.target.value }))}
                            >
                              {["current", ...attempts.map((a) => String(a.id))].map((key) => {
                                const attempt = attempts.find((a) => String(a.id) === key);
                                return (
                                  <SelectItem key={key} textValue={attempt ? `历史 #${key}` : currentLabel}>
                                    {attempt ? `#${attempt.attempt_no} ${attempt.status} · ${attempt.created_at.slice(5, 16)}` : `${currentLabel} · ${row.status}`}
                                  </SelectItem>
                                );
                              })}
                            </Select>
                          </div>
                        );
                      })}
                    </div>
                    <div className="mt-2 flex justify-end">
                      <Button
                        size="sm"
                        color="primary"
                        variant="flat"
                        isDisabled={exportCaseIds.length === 0}
                        onPress={() => {
                          const ids = exportCaseIds.length === exportRows.length ? undefined : exportCaseIds;
                          window.open(exportCustomUrl(detail.run.id, sourceMap, exportType, exportFormat, exportDetail, watermark, ids), "_blank");
                        }}
                      >
                        导出选择结果
                      </Button>
                    </div>
                  </details>
                      {detail.run.status === "failed" && (
                        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-default-100 pt-2">
                          <Button size="sm" variant="light" onPress={() => exportFailedEvidence(detail.run.id, "md")}>未通过 MD</Button>
                          <Button size="sm" variant="light" onPress={() => exportFailedEvidence(detail.run.id, "txt")}>未通过 TXT</Button>
                        </div>
                      )}
                    </div>
                  )}
                  <div ref={listRef} onScroll={onListScroll} className="min-h-[10rem] flex-1 overflow-y-auto rounded-medium border border-default-200" aria-label="测试用例">
                    {cases.length === 0 && <p className="py-8 text-center text-sm text-default-400">没有匹配的用例</p>}
                    {cases.map((row) => {
                      const assessment = row.status === "skipped" ? diagnosticAssessment(row.metrics) : undefined;
                      const hasFormatWarning = row.status === "passed" && Boolean(row.defects) && row.defects !== "[]";
                      const preserveReport = row.case_id === "M-30" && preserveVideoReport;
                      const latestRecheck = attemptsByCase.get(row.case_id)?.filter((attempt) => attempt.attempt_no > 0).slice(-1)[0];
                      const isExpanded = expanded.has(row.case_id);
                      const isPickable = terminal && row.level !== "gate" && row.group !== "gate";
                      const resultLabel = row.result_status && (terminal || !["pending", "running"].includes(row.status))
                        ? {unexecuted: "未执行", observation: "仅诊断", inconclusive: "待核实", exempt: "豁免", passed: "通过", failed: "失败"}[row.result_status]
                        : (assessment ?? caseLabel[row.status]);
                      const level = levelNote[row.level] ?? row.level;
                      const isCurrent = row.status === "running";
                      const tone = row.result_status ?? (assessment === "证据不足" ? "inconclusive" : assessment === "仅诊断" ? "observation" : row.status);
                      return <div key={row.case_id} data-case-id={row.case_id} className="border-b border-default-200 last:border-0">
                        <div className={`flex min-w-0 items-center gap-1 ${isCurrent ? "border-l-2 border-l-primary pl-[6px]" : "pl-2"} ${isExpanded ? "bg-default-50" : isCurrent ? "bg-primary-50/40" : "hover:bg-default-50"}`}>
                          {terminal && <div className="grid w-7 shrink-0 place-items-center">
                            {isPickable && <Checkbox size="sm" aria-label={`选择复测 ${row.case_id}`} isSelected={picked.has(row.case_id)} onValueChange={(on) => setPicked((prev) => {
                              const next = new Set(prev);
                              if (on) next.add(row.case_id); else next.delete(row.case_id);
                              return next;
                            })} />}
                          </div>}
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-controls={isExpanded ? `case-detail-${row.case_id}` : undefined}
                            className="grid min-h-10 min-w-0 flex-1 grid-cols-[3.5rem_minmax(0,1fr)_1rem] items-center gap-x-2 px-1 py-1.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:grid-cols-[3.75rem_minmax(4.25rem,1fr)_minmax(0,1.8fr)_5.5rem_3rem_1rem] sm:gap-x-3 sm:pr-3"
                            onClick={() => setExpanded((prev) => {
                              const next = new Set(prev);
                              if (next.has(row.case_id)) next.delete(row.case_id); else next.add(row.case_id);
                              return next;
                            })}
                          >
                            <StatusPill tone={tone}>{resultLabel}</StatusPill>
                            <span title={row.case_id} className="col-start-2 min-w-0 truncate font-mono text-[11px] text-default-600 sm:text-xs">{row.case_id}</span>
                            <span title={row.name} className="col-start-2 row-start-2 min-w-0 truncate font-medium sm:col-start-3 sm:row-start-1">{row.name}</span>
                            <span className="hidden truncate text-xs text-default-600 sm:block">
                              {level}{hasFormatWarning && <span className="ml-1 text-warning-700">格式警告</span>}
                            </span>
                            <span className="hidden text-right text-xs tabular-nums text-default-500 sm:block">{row.duration_ms > 0 ? `${Math.round(row.duration_ms / 1000)}s` : "—"}</span>
                            <span aria-hidden="true" className={`col-start-3 row-start-1 mx-auto block size-1.5 rotate-45 border-b border-r border-default-500 sm:col-start-6 ${isExpanded ? "rotate-[225deg]" : ""}`} />
                          </button>
                        </div>
                        {isExpanded && (
                          <div id={`case-detail-${row.case_id}`} className="border-t border-default-100">
                            <div className="space-y-1 px-3 py-2 text-xs text-default-600">
                              <p className="break-all font-mono">{row.case_id}</p>
                              <p className="break-words text-sm font-medium text-foreground">{row.name}</p>
                              <p className="sm:hidden">{level}{row.duration_ms > 0 && ` · ${Math.round(row.duration_ms / 1000)}s`}{hasFormatWarning && " · 格式警告"}</p>
                              {row.summary && <p className="break-words leading-relaxed">{row.summary}</p>}
                            </div>
                            {terminal && (
                              <div className="flex flex-wrap items-center gap-3 border-t border-default-100 px-2 py-2">
                                <label className="flex items-center gap-1 text-xs text-default-500">
                                  <input type="checkbox" checked={includeGates} onChange={(e) => setIncludeGates(e.target.checked)} />
                                  同时执行 G1/G2 前置闸门
                                </label>
                                <Button
                                  size="sm"
                                  variant="flat"
                                  color="warning"
                                  isLoading={rechecking === row.case_id}
                                  onPress={() => startRecheck(row.case_id)}
                                >
                                  复测此细则
                                </Button>
                                <Button size="sm" variant="flat" aria-expanded={comparisonCase === row.case_id}
                                  onPress={() => setComparisonCase((id) => id === row.case_id ? "" : row.case_id)}>
                                  与官方对照
                                </Button>
                                <span className="text-[11px] text-default-400">{preserveReport ? "复测结果单独保存，原报告保留初测裁决。" : "「复测此细则」会更新当前报告。"}</span>
                              </div>
                            )}
                            {row.review_reason && <p className="px-2 py-1 text-xs text-default-600">{row.review_reason}</p>}
                            {row.score_status && <p className="px-2 py-1 text-xs text-default-600">评分说明 · {{passed: "通过", failed: "未通过", inconclusive: "证据不足", observation: "仅诊断"}[row.score_status]}</p>}
                            {latestRecheck && <p className="px-2 py-1 text-xs text-default-600">复测 #{latestRecheck.attempt_no} · {latestRecheck.score_grade ? latestRecheck.score_grade + " · 单项复测 · " : ""}{latestRecheck.summary}</p>}
                            <OfficialComparison key={`${detail.run.id}:${row.case_id}`} runID={detail.run.id} caseID={row.case_id} open={comparisonCase === row.case_id} />
                            <EvidenceDetail runId={detail.run.id} row={row} />
                          </div>
                        )}
                      </div>;
                    })}
                  </div>
                </>
              )}
            </DrawerBody>
          </>
        )}
      </DrawerContent>
    </Drawer>
  );
}

function diagnosticAssessment(raw?: string) {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw)?.assessment;
    if (value === "inconclusive") return "证据不足";
    if (value === "observation") return "仅诊断";
  } catch {
    return undefined;
  }
}

// 用例结果标签：小尺寸、低饱和底色，用色点区分状态。
const resultTone: Record<string, { pill: string; dot: string }> = {
  passed: { pill: "bg-success-50 text-success-700", dot: "bg-success-500" },
  failed: { pill: "bg-danger-50 text-danger-700", dot: "bg-danger-500" },
  inconclusive: { pill: "bg-warning-50 text-warning-700", dot: "bg-warning-500" },
  observation: { pill: "bg-default-100 text-default-600", dot: "bg-default-400" },
  unexecuted: { pill: "bg-default-100 text-default-500", dot: "bg-default-300" },
  exempt: { pill: "bg-default-100 text-default-600", dot: "bg-default-400" },
  running: { pill: "bg-primary-50 text-primary-700", dot: "bg-primary-500" },
  pending: { pill: "bg-default-100 text-default-500", dot: "bg-default-300" },
  skipped: { pill: "bg-default-100 text-default-600", dot: "bg-default-400" },
};

function StatusPill({ tone, children }: { tone: string; children: ReactNode }) {
  const style = resultTone[tone] ?? resultTone.skipped;
  return (
    <span className={`inline-flex h-5 max-w-full items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 text-[11px] font-medium leading-none ${style.pill}`}>
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${style.dot}${tone === "running" ? " animate-pulse" : ""}`} />
      <span className="truncate">{children}</span>
    </span>
  );
}

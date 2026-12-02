import { useCallback, useEffect, useMemo, useState } from "react";
import {
  addToast,
  Button,
  Checkbox,
  Chip,
  Divider,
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
import { useAuth } from "../../../auth/AuthContext";
import OfficialComparison from "../OfficialComparison";
import EvidenceDetail from "../EvidenceDetail";
import {
  caseColor,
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
  const { session } = useAuth();
  const canCompare = session?.user?.role === "admin";
  const [detail, setDetail] = useState<{ run: Run; cases: CaseRow[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [caseQuery, setCaseQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [onlyFailed, setOnlyFailed] = useState(false);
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
    setPicked(new Set());
    setRechecking("");
    setComparisonCase("");
    setAttemptBundles([]);
    setSourceMap({});
    setExcludedFromExport(new Set());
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

  const failed = detail?.cases.filter((row) => (row.score_status ?? row.status) === "failed").length ?? 0;
  return (
    <Drawer isOpen={!!run} onOpenChange={(open) => { if (!open) onClose(); }} placement="right" size="5xl" scrollBehavior="inside" classNames={{ base: "w-full sm:max-w-6xl", body: "gap-4" }}>
      <DrawerContent>
        {(close) => (
          <>
            <DrawerHeader className="flex flex-col gap-2 border-b border-default-200 pb-3">
              <div className="flex w-full flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs text-default-400">任务详情 · {detail?.run.model || "大模型准入"}</p>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                    <span className="break-all font-mono text-lg font-semibold sm:text-xl">{detail ? hostOf(detail.run.base_url) : "任务详情"}</span>
                    <span className="text-sm text-default-500">{detail?.run.model}</span>
                    {detail && <Chip size="sm" variant="flat" color={statusColor[detail.run.status]} className="h-5 text-[10px]">{statusLabel[detail.run.status]}</Chip>}
                    {detail?.run.assessed ? <Chip size="sm" variant="flat" color={detail.run.quality?.limitation ? "warning" : gradeColor(gradeOf(detail.run))} className="h-5 text-[10px]">{detail.run.quality?.a_plus_withheld ? "暂不授予 A+" : "评级 " + gradeOf(detail.run)} · {detail.run.passed}/{detail.run.quality?.scope_total ?? detail.run.total_cases} · {detail.run.pass_rate?.toFixed(1)}% · {detail.run.quality?.scope || "本次测试"}</Chip> : null}
                  </div>
                  {detail && (
                    <p className="mt-1 text-xs text-default-400">
                      任务 ID：<span className="select-all font-mono text-default-500">{detail.run.id}</span> · {displayTime(detail.run.created_at)} · {detail.run.done_cases}/{detail.run.total_cases} 项
                    </p>
                  )}
                  {detail && <p className="mt-1 break-words text-xs text-default-500">测试标准 {standardDisplayName(detail.run.suite, detail.run.suite_name)}</p>}
                  {detail?.run.source_run_id && <p className="mt-1 text-xs text-default-600">原任务 {detail.run.source_run_id} · 结果仅适用于本次复测范围</p>}
                  {detail?.run.quality && (
                    <div className="mt-1 space-y-0.5 text-xs">
                      <p>勾选 {detail.run.quality.selection.total} · 自动闸门 {detail.run.quality.gates.total} · 实际执行 {detail.run.quality.selection.executed + detail.run.quality.gates.executed}（含闸门 {detail.run.quality.gates.executed}） · 已判定 {detail.run.assessed ?? 0}/{detail.run.quality.scope_total}</p>
                      <p>勾选结果 · 通过 {detail.run.quality.selection.passed} · 失败 {detail.run.quality.selection.failed} · 待核实 {detail.run.quality.selection.inconclusive} · 仅诊断 {detail.run.quality.selection.observation} · 未执行 {detail.run.quality.selection.unexecuted} · 豁免 {detail.run.quality.selection.exempt}</p>
                      {detail.run.quality.limitation && <p className="text-warning">{detail.run.quality.limitation}</p>}
                      {!!detail.run.quality.critical_failures?.length && <p className="text-danger">必过项失败 · {detail.run.quality.critical_failures.join("、")}</p>}
                      {!!detail.run.quality.performance_failures?.length && <p className="text-danger">性能不达标 · {detail.run.quality.performance_failures.join("、")}</p>}
                      {!!detail.run.quality.benchmark_request_failures?.length && <p className="text-danger">性能校准请求失败 · {detail.run.quality.benchmark_request_failures.join("、")}</p>}
                      {!!detail.run.quality.cache_failures?.length && <p className="text-danger">缓存判据未通过 · {detail.run.quality.cache_failures.join("、")}</p>}
                      {!!detail.run.quality.low_cache_observations?.length && <p className="text-warning">性能档缓存命中偏低（观察） · {detail.run.quality.low_cache_observations.join("、")}</p>}
                      {detail.run.quality.historical_review && <p className="text-default-500">历史只读复核 · 原评级 {detail.run.quality.original_grade}，依据留档证据重算评分</p>}
                    </div>
                  )}
                  {detail?.run.task_note && <p className="mt-1 text-xs text-warning">任务备注：{detail.run.task_note}</p>}
                </div>
                <Button size="sm" variant="light" onPress={close}>关闭</Button>
              </div>
              {detail && (
                <div className="flex w-full flex-wrap items-center gap-2">
                  {detail.run.status === "running" && <Button size="sm" variant="flat" color="warning" onPress={() => act(pauseRun, detail.run.id, "已请求暂停")}>暂停</Button>}
                  {["paused", "aborted"].includes(detail.run.status) && <Button size="sm" color="primary" variant="flat" onPress={() => act(resumeRun, detail.run.id, "已继续")}>继续跑</Button>}
                  {["queued", "running", "pausing", "paused"].includes(detail.run.status) && (
                    <Button size="sm" variant="flat" color="danger" onPress={() => act(abortRun, detail.run.id, detail.run.status === "queued" ? "已取消排队" : "已终止")}>
                      {detail.run.status === "queued" ? "取消排队" : "终止"}
                    </Button>
                  )}
                  {detail.run.status === "failed" && (
                    <>
                      <Button size="sm" variant="flat" onPress={() => exportFailedEvidence(detail.run.id, "md")}>未通过 MD</Button>
                      <Button size="sm" variant="flat" onPress={() => exportFailedEvidence(detail.run.id, "txt")}>未通过 TXT</Button>
                    </>
                  )}
                  {detail.run.stop_reason && <span className="text-xs text-default-400">{detail.run.stop_reason}</span>}
                </div>
              )}
            </DrawerHeader>
            <DrawerBody>
              {loading && !detail && <div className="flex items-center gap-2 py-8 text-sm text-default-500"><Spinner size="sm" /> 正在加载任务详情…</div>}
              {error && <p className="rounded-medium bg-danger/10 p-3 text-sm text-danger">{error}</p>}
              {detail && (
                <>
                  <div className="flex justify-end">
                    <details className="w-full rounded-medium border border-default-200 px-3 py-2 sm:w-auto">
                      <summary className="cursor-pointer text-sm font-medium text-primary">导出报告</summary>
                      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-[110px_100px_90px_90px_auto]">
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
                    </details>
                  </div>
                  <details className="rounded-medium border border-default-200 px-3 py-2">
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
                  <Divider />
                  {["succeeded", "failed", "aborted"].includes(detail.run.status) && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" color="primary" variant="flat" isDisabled={!failed} onPress={() => draftRetest("failed")}>复测失败项{failed ? `（${failed}）` : ""}</Button>
                      <Button size="sm" variant="flat" isDisabled={!picked.size} onPress={() => draftRetest("selected")}>复测选中项{picked.size ? `（${picked.size}）` : ""}</Button>
                      <Button size="sm" variant="flat" onPress={() => draftRetest("complete")}>完整复测</Button>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Input size="sm" className="min-w-[220px] flex-1" label="筛选用例" placeholder="ID / 名称 / 说明" value={caseQuery} onValueChange={setCaseQuery} isClearable />
                    <Button size="sm" variant={onlyFailed ? "solid" : "flat"} color={onlyFailed ? "danger" : "default"} onPress={() => setOnlyFailed((v) => !v)}>
                      仅看失败 {failed}/{detail.cases.length}
                    </Button>
                  </div>
                  <div className="flex flex-col gap-1">
                    {cases.length === 0 && <p className="py-8 text-center text-sm text-default-400">没有匹配的用例</p>}
                    {cases.map((row) => {
                      const assessment = row.status === "skipped" ? diagnosticAssessment(row.metrics) : undefined;
                      const hasFormatWarning = row.status === "passed" && Boolean(row.defects) && row.defects !== "[]";
                      const preserveReport = row.case_id === "M-30" && preserveVideoReport;
                      const latestRecheck = attemptsByCase.get(row.case_id)?.filter((attempt) => attempt.attempt_no > 0).slice(-1)[0];
                      return <div key={row.case_id} className="rounded-medium border border-default-100">
                        <div
                          className="grid cursor-pointer grid-cols-[68px_76px_minmax(0,1fr)_auto] items-center gap-2 px-2 py-2 text-sm hover:bg-default-50 max-sm:grid-cols-[68px_minmax(0,1fr)_auto]"
                          onClick={() => setExpanded((prev) => {
                            const next = new Set(prev);
                            if (next.has(row.case_id)) next.delete(row.case_id);
                            else next.add(row.case_id);
                            return next;
                          })}
                        >
                          <Chip size="sm" variant="flat" color={caseColor[row.result_status ?? row.status] ?? caseColor[row.status]} className="h-5 justify-center text-[10px]">{row.result_status && (["succeeded", "failed", "aborted"].includes(detail.run.status) || !["pending", "running"].includes(row.status)) ? ({unexecuted: "未执行", observation: "仅诊断", inconclusive: "待核实", exempt: "豁免", passed: "通过", failed: "失败"}[row.result_status]) : (assessment ?? caseLabel[row.status])}</Chip>
                          <span className="font-mono text-xs text-default-400">{row.case_id}{row.automatic_gate ? " · 闸门" : ""}</span>
                          <div className="flex min-w-0 items-center gap-2">
                            {["succeeded", "failed", "aborted"].includes(detail.run.status) && row.level !== "gate" && row.group !== "gate" &&
                              <span onClick={(event) => event.stopPropagation()}>
                                <Checkbox size="sm" aria-label={`选择复测 ${row.case_id}`} isSelected={picked.has(row.case_id)} onValueChange={(on) => setPicked((prev) => {
                                  const next = new Set(prev);
                                  if (on) next.add(row.case_id); else next.delete(row.case_id);
                                  return next;
                                })} />
                              </span>}
                            <span className="truncate">{row.name}</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <Chip size="sm" variant="bordered" color={row.level === "P0" ? "danger" : "default"} className="h-5 text-[10px]">{levelNote[row.level] ?? row.level}</Chip>
                            {hasFormatWarning && <Chip size="sm" variant="flat" color="warning" className="h-5 text-[10px]">格式警告</Chip>}
                            {row.duration_ms > 0 && <span className="text-xs text-default-300">{Math.round(row.duration_ms / 1000)}s</span>}
                            <span className="text-xs text-default-400">{expanded.has(row.case_id) ? "▲" : "▼"}</span>
                          </div>
                          {row.summary && <p className={`col-span-full text-xs text-default-400 ${expanded.has(row.case_id) ? "break-words" : "truncate"}`}>{row.summary}</p>}
                        </div>
                        {expanded.has(row.case_id) && (
                          <>
                            {["succeeded", "failed", "aborted"].includes(detail.run.status) && (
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
                                {canCompare && <Button size="sm" variant="flat" aria-expanded={comparisonCase === row.case_id}
                                  onPress={() => setComparisonCase((id) => id === row.case_id ? "" : row.case_id)}>
                                  与官方对照
                                </Button>}
                                <span className="text-[11px] text-default-400">{preserveReport ? "复测结果单独保存，原报告保留初测裁决。" : "「复测此细则」会更新当前报告。"}</span>
                              </div>
                            )}
                            {row.review_reason && <p className="px-2 py-1 text-xs text-default-600">{row.review_reason}</p>}
                            {row.score_status && <p className="px-2 py-1 text-xs text-default-600">评分说明 · {{passed: "通过", failed: "未通过", inconclusive: "证据不足", observation: "仅诊断"}[row.score_status]}</p>}
                            {latestRecheck && <p className="px-2 py-1 text-xs text-default-600">复测 #{latestRecheck.attempt_no} · {latestRecheck.score_grade ? latestRecheck.score_grade + " · 单项复测 · " : ""}{latestRecheck.summary}</p>}
                            {canCompare && <OfficialComparison key={`${detail.run.id}:${row.case_id}`} runID={detail.run.id} caseID={row.case_id} open={comparisonCase === row.case_id} />}
                            <EvidenceDetail runId={detail.run.id} row={row} />
                          </>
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

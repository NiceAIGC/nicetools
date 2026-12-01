import { useEffect, useState } from "react";
import { Button, Chip } from "@heroui/react";
import { getOfficialComparison, startOfficialComparison, type ComparisonPlan, type ComparisonSample } from "./api";

function yesNo(value?: boolean) {
  return value === undefined ? "—" : value ? "是" : "否";
}

function Observation({ title, sample }: { title: string; sample: ComparisonSample }) {
  return (
    <div className="min-w-0 rounded-small bg-default-50 px-3 py-2">
      <h5 className="font-semibold">{title}</h5>
      <p>HTTP {sample.http || "—"}{sample.error && ` · ${sample.error === "transport" ? "连接或超时" : "解析异常"}`} · 结束原因 {sample.finish ?? "—"}</p>
      <p>标准响应结构 {yesNo(sample.envelope)} · 有正文 {yesNo(sample.content_present)}</p>
      {sample.json_valid !== undefined && <p>JSON 有效 {yesNo(sample.json_valid)} · 指定字段和值正确 {yesNo(sample.expected_fields)}</p>}
      <p className="tabular-nums">Token：输入 {sample.prompt ?? "—"} · 输出 {sample.completion ?? "—"} · 总计 {sample.total ?? "—"}</p>
    </div>
  );
}

export default function OfficialComparison({ runID, caseID, open }: { runID: string; caseID: string; open: boolean }) {
  const [plan, setPlan] = useState<ComparisonPlan>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setError("");
    getOfficialComparison(runID, caseID)
      .then((value) => { if (current) setPlan(value); })
      .catch((err: Error) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [runID, caseID, open]);

  if (!open) return null;
  const run = async () => {
    if (busy || !plan?.eligible || !plan.configured) return;
    setBusy(true);
    setError("");
    try {
      const latest = await startOfficialComparison(runID, caseID);
      setPlan({ ...plan, latest });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const latest = plan?.latest;
  return (
    <section aria-label="官方对照详情" className="space-y-3 border-t border-default-100 bg-default-50/40 px-3 py-3 text-xs sm:px-4">
      <h4 className="text-sm font-semibold">与 Kimi 官方对照</h4>
      {!plan && !error && <p role="status">正在读取对照结果…</p>}
      {plan && <>
        <p className="break-words text-default-700">{caseID} · {plan.case_name}</p>
        <dl className="grid gap-1 text-default-600 sm:grid-cols-2">
          <div><dt className="inline">供应商模型 </dt><dd className="inline font-mono">{plan.supplier_model}</dd></div>
          <div><dt className="inline">官方模型 </dt><dd className="inline font-mono">{plan.official_model || "—"}</dd></div>
        </dl>
        {plan.reason && <p className="text-default-700">{plan.reason}</p>}
        {plan.eligible && plan.configured && <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" color="primary" variant="flat" isLoading={busy} onPress={run}>运行对照</Button>
        </div>}
      </>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {latest && <div aria-live="polite" className="space-y-2 rounded-medium border border-default-200 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">最近一次对照</span>
          <Chip size="sm" variant="flat" color={latest.status === "可比指标一致" ? "success" : "warning"}>{latest.status}</Chip>
          <time dateTime={latest.started_at} className="text-default-500">{new Date(latest.started_at).toLocaleString("zh-CN")}</time>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Observation title="供应商" sample={latest.supplier} />
          <Observation title="Kimi 官方" sample={latest.official} />
        </div>
        {latest.differences.length > 0 && <p>观察结果：{latest.differences.join("、")}</p>}
        <p className="text-default-600">对照结果独立保存。原报告与准入裁决保留。</p>
      </div>}
    </section>
  );
}

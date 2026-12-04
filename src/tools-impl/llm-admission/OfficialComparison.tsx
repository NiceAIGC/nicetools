import { useEffect, useState } from "react";
import { Button, Chip } from "@heroui/react";
import { getOfficialComparison, startOfficialComparison, type ComparisonPlan, type ComparisonSample, type GLMComparisonSide } from "./api";

function yesNo(value?: boolean) {
  return value === undefined ? "—" : value ? "是" : "否";
}

function Observation({ title, sample }: { title: string; sample: ComparisonSample }) {
  return (
    <div className="min-w-0 rounded-small bg-default-50 px-3 py-2">
      <h5 className="font-semibold">{title}</h5>
      <p>HTTP {sample.http || "—"}{sample.error && ` · ${sample.error === "transport" ? "连接或超时" : "解析异常"}`} · 结束原因 {sample.finish ?? "—"}</p>
      <p>标准响应结构 {yesNo(sample.envelope)} · 有正文 {yesNo(sample.content_present)}{sample.stream_complete !== undefined && ` · SSE 完整 ${yesNo(sample.stream_complete)}`}</p>
      {sample.json_valid !== undefined && <p>JSON 有效 {yesNo(sample.json_valid)} · 指定字段和值正确 {yesNo(sample.expected_fields)}</p>}
      {sample.probe_rejected !== undefined && <p>明确拒绝本次参数 {yesNo(sample.probe_rejected)}</p>}
      {sample.rejection_cause && <p>拒绝原因 {sample.rejection_cause}</p>}
      <p className="tabular-nums">Token：输入 {sample.prompt ?? "—"} · 输出 {sample.completion ?? "—"} · 总计 {sample.total ?? "—"}</p>
      {(sample.cache_read !== undefined || sample.cache_write !== undefined) && <p>缓存 Token：读取 {sample.cache_read ?? "—"} · 写入 {sample.cache_write ?? "—"}</p>}
    </div>
  );
}

function GLMSide({ title, side }: { title: string; side: GLMComparisonSide }) {
  return <div className="min-w-0 rounded-small bg-default-50 p-2">
    <h5 className="font-semibold">{title} · {side.status === "passed" ? "通过" : side.status === "failed" ? "失败" : "证据不足"}</h5>
    <p className="break-words">{side.summary}</p>
    {side.evidence?.map((item, index) => <details key={index} className="mt-2">
      <summary className="cursor-pointer break-all">{item.label} · HTTP {item.result.http_status || "—"} · {item.result.e2e_ms ?? "—"} ms · {item.result.request_id || "无 Request ID"}</summary>
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify({ 请求: item.request, 响应与用量: item.result }, null, 2)}</pre>
    </details>)}
  </div>;
}

export default function OfficialComparison({ runID, caseID, open }: { runID: string; caseID: string; open: boolean }) {
  const [plan, setPlan] = useState<ComparisonPlan>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  useEffect(() => {
    if (!open) return;
    let current = true;
    setError("");
    getOfficialComparison(runID, caseID)
      .then((value) => {
        if (current) {
          setPlan(value);
          const eligible = value.requests?.filter((request) => !request.reason) ?? [];
          setSelected(eligible.length === 1 ? eligible[0].id : "");
        }
      })
      .catch((err: Error) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [runID, caseID, open]);

  if (!open) return null;
  const request = plan?.requests?.find((item) => item.id === selected && !item.reason);
  const run = async () => {
    if (busy || !plan?.eligible || !plan.configured || (!request && !plan.whole_case)) return;
    setBusy(true);
    setError("");
    try {
      const latest = await startOfficialComparison(runID, caseID, request?.id ?? "");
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
      <h4 className="text-sm font-semibold">{plan?.whole_case ? "与官方基准对照" : "与 Kimi 官方对照"}</h4>
      {!plan && !error && <p role="status">正在读取对照结果…</p>}
      {plan && <>
        <p className="break-words text-default-700">{caseID} · {plan.case_name}</p>
        <dl className="grid gap-1 text-default-600 sm:grid-cols-2">
          <div><dt className="inline">供应商模型 </dt><dd className="inline font-mono">{plan.supplier_model}</dd></div>
          <div><dt className="inline">官方模型 </dt><dd className="inline font-mono">{plan.official_model || "—"}</dd></div>
        </dl>
        {!plan.configured && <p role="status" className="text-warning-700">{plan.whole_case ? "请先在「官方配置」保存个人 GLM 基准。" : "服务端尚未配置 Kimi 官方 Key，请联系维护人员。"}</p>}
        {!plan.eligible && plan.reason && <p className="text-default-700">{plan.reason}</p>}
        {!!plan.requests?.length && <label className="block space-y-1">
          <span>留档请求</span>
          <select className="block w-full rounded-small border border-default-200 bg-content1 px-2 py-1" value={selected} disabled={busy} onChange={(event) => setSelected(event.target.value)}>
            <option value="">请选择一条请求</option>
            {plan.requests.map((item, i) => <option key={item.id} value={item.id} disabled={!!item.reason}>
              {i + 1}. {item.label || "原始请求"}{item.reason ? ` · ${item.reason}` : ` · ${item.protocol}${item.stream ? " SSE" : ""}`}
            </option>)}
          </select>
        </label>}
        {request && <p>供应商与官方各发 1 次，原请求输出上限 {request.max_tokens} Token。</p>}
        {plan.whole_case && <p>两侧完整执行本细则，长上下文和负载用例会按原测试规模发出请求。</p>}
        {plan.eligible && <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" color="primary" variant="flat" isLoading={busy} isDisabled={(!request && !plan.whole_case) || !plan.configured} onPress={run}>运行对照</Button>
        </div>}
      </>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {latest && <div aria-live="polite" className="space-y-2 rounded-medium border border-default-200 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">最近一次对照</span>
          <Chip size="sm" variant="flat" color={latest.status === "可比指标一致" ? "success" : "warning"}>{latest.status}</Chip>
          <time dateTime={latest.started_at} className="text-default-500">{new Date(latest.started_at).toLocaleString("zh-CN")}</time>
        </div>
        {latest.glm ? <div className="grid gap-2 sm:grid-cols-2">
          <GLMSide title="供应商" side={latest.glm.supplier} />
          <GLMSide title={`官方 · ${latest.glm.official_model}`} side={latest.glm.official} />
        </div> : <div className="grid gap-2 sm:grid-cols-2">
          <Observation title="供应商" sample={latest.supplier} />
          <Observation title="Kimi 官方" sample={latest.official} />
        </div>}
        {latest.differences.length > 0 && <p>观察结果：{latest.differences.join("、")}</p>}
        <p className="text-default-600">对照结果独立保存。原报告与准入裁决保留。</p>
      </div>}
    </section>
  );
}

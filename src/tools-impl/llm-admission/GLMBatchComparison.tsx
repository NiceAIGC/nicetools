import { useEffect, useState } from "react";
import { Button, Checkbox } from "@heroui/react";
import { json, toolApi } from "../../api/client";
import { listSuites, type SuiteCase } from "./api";

type BatchView = {
  batch: { id: number; state: string; case_ids: string[]; current_case: string; phase: string } | null;
  cases?: { case_id: string; status: string; supplier: string; official: string }[];
  done?: number;
  summary?: Record<string, number>;
  supplier_failed?: number;
  official_failed?: number;
};
const states: Record<string, string> = { running: "执行中", pausing: "当前项完成后暂停", paused: "已暂停", interrupted: "已中断", completed: "已完成" };
const outcomes: Record<string, string> = { passed: "通过", failed: "失败", skipped: "证据不足" };
const verdicts = ["兼容", "供应商异常", "官方异常", "双方失败，需核查", "证据不足"];

export default function GLMBatchComparison({ runID }: { runID: string }) {
  const path = `/runs/${encodeURIComponent(runID)}/glm-batch`;
  const [view, setView] = useState<BatchView>();
  const [cases, setCases] = useState<SuiteCase[]>([]);
  const [scope, setScope] = useState("default");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void toolApi<BatchView>("llm-admission", path).then((value) => { if (active) setView(value); })
        .catch((error) => { if (active) setError((error as Error).message); });
    };
    refresh();
    void listSuites().then((suites) => {
      if (active) setCases(suites.find((item) => item.id === "glm-5.4-v1")?.cases.filter((item) => !item.disabled) ?? []);
    }).catch((error) => { if (active) setError((error as Error).message); });
    const timer = window.setInterval(refresh, 1800);
    return () => { active = false; window.clearInterval(timer); };
  }, [path]);

  const batch = view?.batch;
  const current = view?.cases?.find((item) => item.case_id === batch?.current_case);
  const sideStatus = (side: "supplier" | "official") =>
    outcomes[current?.[side] ?? ""] || (batch?.phase === side
      ? batch.state === "interrupted" ? "执行中断" : "执行中"
      : "等待");
  const change = async (action: "start" | "pause" | "resume" | "report") => {
    setBusy(true);
    setError("");
    try {
      if (action === "report" && batch) {
        const report = await toolApi<BatchView>("llm-admission", `${path}?id=${batch.id}&evidence=1`);
        const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `glm54-comparison-${batch.id}.json`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        return;
      }
      if (action === "start") {
        await toolApi("llm-admission", path, json("POST", { mode: scope, case_ids: [...picked] }));
      } else if (batch) {
        await toolApi("llm-admission", `${path}/${batch.id}/${action}`, json("POST", {}));
      }
      setView(await toolApi<BatchView>("llm-admission", path));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const count = scope === "selected" ? picked.size : cases.filter((item) => scope === "all" || !item.default_skip).length;
  return <div className="shrink-0 space-y-2 rounded-medium border border-default-200 px-3 py-2 text-xs">
    {view && (!batch || batch.state === "completed") && <>
      <div className="flex flex-wrap items-center gap-2">
        <select className="rounded-small border border-default-200 bg-content1 px-2 py-1" aria-label="批量对照范围" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="default">默认范围（{cases.filter((item) => !item.default_skip).length} 项）</option>
          <option value="all">全部（{cases.length} 项）</option>
          <option value="selected">自定义勾选</option>
        </select>
        <Button size="sm" color="primary" isDisabled={!count || busy} onPress={() => void change("start")}>运行双路对照（{count} 项）</Button>
      </div>
      {scope === "selected" && <div className="grid max-h-36 gap-1 overflow-auto">
        {cases.map((item) => <Checkbox key={item.id} size="sm" isSelected={picked.has(item.id)} onValueChange={(checked) => {
          setPicked((previous) => { const next = new Set(previous); if (checked) next.add(item.id); else next.delete(item.id); return next; });
        }}>{item.id} · {item.name}</Checkbox>)}
      </div>}
    </>}
    {batch && <>
      <p aria-live="polite">{states[batch.state] ?? batch.state} · {view?.done ?? 0}/{batch.case_ids.length} 项{batch.current_case && ` · 当前 ${batch.current_case}`}</p>
      {batch.current_case && <p>供应商 {sideStatus("supplier")} · 官方 {sideStatus("official")}</p>}
      <p className="break-words">{verdicts.map((label) => `${label} ${view?.summary?.[label] ?? 0}`).join(" · ")}</p>
      <p>供应商失败 {view?.supplier_failed ?? 0} 项 · 官方失败 {view?.official_failed ?? 0} 项（含双方失败）</p>
      <div className="flex flex-wrap gap-2">
        {batch.state === "running" && <Button size="sm" variant="light" isDisabled={busy} onPress={() => void change("pause")}>暂停</Button>}
        {["paused", "interrupted"].includes(batch.state) && <Button size="sm" variant="flat" isDisabled={busy} onPress={() => void change("resume")}>继续执行</Button>}
        <Button size="sm" variant="light" isDisabled={busy} onPress={() => void change("report")}>下载对照报告</Button>
      </div>
    </>}
    {error && <p role="alert" className="text-danger">{error}</p>}
  </div>;
}

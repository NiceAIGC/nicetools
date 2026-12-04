import { json, toolApi } from "../../api/client";

const ID = "llm-admission";

export interface SuiteCase {
  id: string;
  name: string;
  level: string;
  group: string;
  capability?: string;
  default_skip?: boolean;
  disabled?: boolean;
  default_mode?: "skip" | "exempt";
  doc: { purpose: string; method: string; expect: string; ref: string };
}

export interface SuiteInfo {
  id: string;
  name: string;
  default_model: string;
  capabilities: { key: string; label: string }[];
  cases: SuiteCase[];
  presets: { key: string; label: string; hint: string; min_minutes?: number; max_minutes?: number }[];
}

interface CaseCounts {
  total: number;
  executed: number;
  passed: number;
  failed: number;
  inconclusive: number;
  observation: number;
  unexecuted: number;
  exempt: number;
}

export interface Run {
  id: string;
  task_note?: string;
  created_by: string;
  suite: string;
  suite_name: string;
  base_url: string;
  primary_domain?: string;
  model: string;
  channel: string;
  preset: string;
  declarations: string;
  case_overrides: string;
  case_ids?: string;
  source_run_id?: string;
  status: "queued" | "running" | "pausing" | "paused" | "succeeded" | "failed" | "aborted";
  verdict: string;
  stop_reason?: string;
  total_cases: number;
  done_cases: number;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  passed?: number;
  failed?: number;
  assessed?: number;
  pass_rate?: number;
  grade?: string;
  quality?: {
    selection: CaseCounts;
    gates: CaseCounts;
    scope: string;
    scope_total: number;
    a_plus_withheld?: boolean;
    cache_failures?: string[];
    low_cache_observations?: string[];
    inconclusive: number;
    observation: number;
    unexecuted: number;
    exempt: number;
    critical_failures?: string[];
    performance_failures?: string[];
    benchmark_request_failures?: string[];
    original_grade?: string;
    historical_review?: boolean;
    limitation?: string;
  };
  progress?: {
    case_id: string;
    case_name: string;
    step?: string;
    done: number;
    total: number;
    requests: number;
    started_at: string;
    updated_at: string;
  };
}

export interface DomainGroup {
  domain: string;
  note: string;
  name: string;
  hosts: string[];
  models: string[];
  channels: string[];
  run_count: number;
  active_count: number;
  latest?: Run;
  last_completed?: Run;
  failed_by_level: Record<string, number>;
  runs: Run[];
}

export type BatchRetest = {run: Run; ids: string[]; mode: "failed" | "selected" | "complete"};

export interface CaseRow {
  id: number;
  seq: number;
  case_id: string;
  group: string;
  name: string;
  level: string;
  status: "pending" | "running" | "passed" | "failed" | "exempt" | "skipped";
  review_reason?: string;
  result_status?: "passed" | "failed" | "exempt" | "unexecuted" | "observation" | "inconclusive";
  automatic_gate?: boolean;
  score_status?: "passed" | "failed" | "inconclusive" | "observation";
  http_status: number;
  duration_ms: number;
  retries: number;
  summary: string;
  metrics?: string;
  defects: string;
}

export interface CaseAttempt {
  id: number;
  run_id: string;
  case_id: string;
  attempt_no: number;
  score_grade?: string;
  source: "original" | "recheck" | string;
  status: string;
  http_status: number;
  duration_ms: number;
  retries: number;
  request_id?: string;
  summary: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
}

export interface CaseAttemptBundle {
  case_id: string;
  name: string;
  level: string;
  group: string;
  current: CaseRow;
  attempts: CaseAttempt[];
}

export interface CaseEvidenceItem {
  label: string;
  request: string;
  request_headers?: Record<string, string>;
  response: string;
  response_headers?: Record<string, string>;
  http_status: number;
  finish_reason?: string;
  failure_reason?: string;
  duration_ms?: number;
  retries?: number;
}

export interface CaseEvidence {
  case_id: string;
  status: string;
  summary: string;
  doc: { purpose: string; method: string; expect: string; ref: string };
  defects: { level: string; expect: string; actual: string; attribution: string }[];
  explanation: string;
  performance?: { label: string; actual: string; target: string; status: string }[];
  evidence: CaseEvidenceItem[];
}

export interface CreateInput {
  explicit_capabilities?: boolean;
  base_url: string;
  api_key: string;
  model: string;
  channel?: string;
  suite: string;
  preset: string;
  declarations: Record<string, boolean>;
  case_overrides: Record<string, "skip" | "exempt">;
  case_ids?: string[];
  source_run_id?: string;
  task_note?: string;
  domain_note?: string;
  domain_note_dirty?: boolean;
}

export type ExportFormat = "json" | "md" | "pdf";
export type ExportDetail = "full" | "brief";
export type ExportType = "full" | "masked";

export interface CaseCfg {
  case_id: string;
  mode: "" | "skip" | "exempt";
  level: "" | "P0" | "P1" | "P2" | "P3";
}

export const listCaseCfg = () => toolApi<CaseCfg[]>(ID, "/config");
export const saveCaseCfg = (suite: string, cfgs: CaseCfg[]) =>
  toolApi(ID, "/config", json("PUT", { suite, cfgs }));

export function exportUrl(base: string, type: ExportType, format: ExportFormat, detail: ExportDetail, channel?: string, name?: string, watermark = true) {
  const params = new URLSearchParams({ type, format });
  if (detail === "brief") params.set("detail", "brief");
  if (!watermark) params.set("watermark", "0");
  if (channel) params.set("channel", channel);
  if (name) params.set("name", name);
  return `${base}${base.includes("?") ? "&" : "?"}${params}`;
}

export const listSuites = () => toolApi<SuiteInfo[]>(ID, "/suites");
export const listRuns = () => toolApi<Run[]>(ID, "/runs");
export const listDomainGroups = () => toolApi<{ groups: DomainGroup[] }>(ID, "/runs/domains");
export const saveDomainNote = (domain: string, note: string) =>
  toolApi<{ domain: string; note: string }>(ID, `/domains/${encodeURIComponent(domain)}/note`, json("PUT", { note }));
export const getDomainProfile = (baseURL: string) =>
  toolApi<{ domain: string; note: string }>(ID, `/domains/profile?base_url=${encodeURIComponent(baseURL)}`);
export const saveRunNote = (runId: string, note: string) =>
  toolApi<{ id: string; task_note: string }>(ID, `/runs/${runId}/note`, json("PUT", { note }));
export const runDetail = (id: string) => toolApi<{ run: Run; cases: CaseRow[] }>(ID, `/runs/${id}`);
export const caseEvidence = (runId: string, caseId: string) => toolApi<CaseEvidence>(ID, `/runs/${runId}/cases/${encodeURIComponent(caseId)}/evidence`);
export const createRun = (input: CreateInput) => toolApi<Run>(ID, "/runs", json("POST", input));
export const recheckCase = (runId: string, caseId: string, includeGates: boolean) =>
  toolApi<CaseAttempt>(ID, `/runs/${runId}/cases/${encodeURIComponent(caseId)}/recheck`, json("POST", { include_gates: includeGates }));
export const listCaseAttempts = (runId: string) => toolApi<{ cases: CaseAttemptBundle[] }>(ID, `/runs/${runId}/attempts`);
export function exportCustomUrl(runId: string, sources: Record<string, string>, type: ExportType, format: ExportFormat, detail: ExportDetail, watermark = true, caseIds?: string[]) {
  const params = new URLSearchParams({ type, format });
  if (detail === "brief") params.set("detail", "brief");
  if (!watermark) params.set("watermark", "0");
  params.set("sources", JSON.stringify(sources));
  if (caseIds) params.set("case_ids", caseIds.join(","));
  return `/api/tools/${ID}/runs/${runId}/export/custom?${params.toString()}`;
}
export const pauseRun = (id: string) => toolApi(ID, `/runs/${id}/pause`, json("POST", {}));
export const resumeRun = (id: string) => toolApi(ID, `/runs/${id}/resume`, json("POST", {}));
export const abortRun = (id: string) => toolApi(ID, `/runs/${id}/abort`, json("POST", {}));

export function exportFailedEvidence(id: string, format: "md" | "txt" = "md") {
  window.open(`/api/tools/${ID}/runs/${id}/export/failed?format=${format}`, "_blank");
}

export function exportRun(id: string, type: ExportType, format: ExportFormat, detail: ExportDetail, channel?: string, name?: string, watermark = true) {
  window.open(exportUrl(`/api/tools/${ID}/runs/${id}/export`, type, format, detail, channel, name, watermark), "_blank");
}

export function exportMerged(ids: string[], type: ExportType, format: ExportFormat, detail: ExportDetail, channel?: string, name?: string, watermark = true) {
  window.open(exportUrl(`/api/tools/${ID}/export/merged?ids=${ids.join(",")}`, type, format, detail, channel, name, watermark), "_blank");
}

export type ComparisonSample = {
  http: number;
  error?: string;
  envelope: boolean;
  content_present: boolean;
  finish?: string;
  json_valid?: boolean;
  expected_fields?: boolean;
  probe_rejected?: boolean;
  rejection_cause?: string;
  prompt?: number;
  completion?: number;
  total?: number;
  cache_read?: number;
  cache_write?: number;
  stream_complete?: boolean;
};

export type GLMComparisonSide = {
  status: string;
  summary: string;
  evidence?: { label: string; request: string; result: { http_status: number; request_id?: string; raw?: string; e2e_ms?: number; usage?: unknown } }[];
};

export type OfficialComparisonResult = {
  id: number;
  status: string;
  started_at: string;
  supplier: ComparisonSample;
  official: ComparisonSample;
  differences: string[];
  request_sha256: string;
  protocol?: string;
  glm?: { official_model: string; official_base: string; supplier: GLMComparisonSide; official: GLMComparisonSide };
};

export type ComparisonPlan = {
  eligible: boolean;
  configured: boolean;
  reason?: string;
  case_name: string;
  supplier_model: string;
  official_model?: string;
  whole_case?: boolean;
  requests?: { id: string; label: string; protocol: string; stream: boolean; max_tokens: number; reason?: string }[];
  latest?: OfficialComparisonResult;
};

const comparisonPath = (runID: string, caseID: string) =>
  `/runs/${encodeURIComponent(runID)}/cases/${encodeURIComponent(caseID)}/official-comparison`;

export const getOfficialComparison = (runID: string, caseID: string) =>
  toolApi<ComparisonPlan>(ID, comparisonPath(runID, caseID));

export const startOfficialComparison = (runID: string, caseID: string, requestID: string) =>
  toolApi<OfficialComparisonResult>(ID, comparisonPath(runID, caseID), json("POST", { confirm: true, request_id: requestID }));

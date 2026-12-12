export interface Cond {
  field: string;
  op: string;
  value?: string;
  values?: string[];
}
export interface Stage {
  conds: Cond[];
  min_count?: number;
}
export type OpName = "filter" | "group_count" | "threshold" | "sequence" | "sort_limit";
export interface Step {
  op: OpName;
  label?: string;
  conds?: Cond[];
  group_by?: string;
  min?: number;
  max?: number;
  key?: string;
  first?: Stage;
  then?: Stage;
  within_minutes?: number;
  sort_by?: string;
  desc?: boolean;
  limit?: number;
}
export interface Plan {
  question?: string;
  steps: Step[];
}

export interface StepTrace {
  index: number;
  op: string;
  summary: string;
  in: number;
  out: number;
  kind: "rows" | "groups";
  micros: number;
}
export interface GroupDTO {
  key: string;
  count: number;
  lines: number[];
  lines_total: number;
  detail?: string;
}
export interface ResultDTO {
  kind: "rows" | "groups";
  total: number;
  lines?: number[];
  lines_total: number;
  groups?: GroupDTO[];
  trace: StepTrace[];
  truncated: boolean;
  elapsed_ms: number;
}
export interface LoadInfo {
  dataset_id: string;
  lines: number;
  records: number;
  malformed: number;
  blank: number;
  malformed_by_reason: Record<string, number>;
  truncated: boolean;
  truncated_why?: string;
}
export interface AskResponse {
  plan: Plan;
  source: string;
  degraded: boolean;
  sanitized: string;
  notes: string[];
  result: ResultDTO;
  elapsed_ms: number;
}
export interface ExecuteResponse {
  plan: Plan;
  result: ResultDTO;
}
export interface RawRow {
  line: number;
  raw: string;
  truncated?: boolean;
}
export interface QuotaInfo {
  global: { calls: number; tokens: number; max_calls: number; max_tokens: number };
  you: { calls: number; tokens: number; max_calls: number; max_tokens: number };
}

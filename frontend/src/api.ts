import type { AskResponse, ExecuteResponse, LoadInfo, Plan, QuotaInfo, RawRow } from "./types";

export class ApiError extends Error {
  status: number;
  notes: string[];
  sanitized?: string;
  constructor(status: number, message: string, notes: string[] = [], sanitized?: string) {
    super(message);
    this.status = status;
    this.notes = notes;
    this.sanitized = sanitized;
  }
}

async function request<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(path, { ...init, signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(
        res.status,
        typeof data.error === "string" ? data.error : `Request failed (${res.status})`,
        Array.isArray(data.notes) ? data.notes : [],
        typeof data.sanitized === "string" ? data.sanitized : undefined,
      );
    }
    return data as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof DOMException && e.name === "AbortError") throw new ApiError(0, "The request timed out");
    throw new ApiError(0, "Could not reach the server");
  } finally {
    clearTimeout(timer);
  }
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const loadFile = (file: File) =>
  request<LoadInfo>("/api/load", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file }, 120_000);

export const ask = (datasetId: string, question: string) =>
  request<AskResponse>("/api/ask", json({ dataset_id: datasetId, question }), 12_000);

export const execute = (datasetId: string, plan: Plan) =>
  request<ExecuteResponse>("/api/execute", json({ dataset_id: datasetId, plan }), 10_000);

export const fetchRows = (datasetId: string, lines: number[]) =>
  request<{ rows: RawRow[] }>("/api/rows", json({ dataset_id: datasetId, lines }), 10_000);

export const getQuota = () => request<QuotaInfo>("/api/quota", { method: "GET" }, 5_000);

import type { LoadInfo, Plan, ResultDTO } from "./types";

export const loadInfo = (id = "ds1"): LoadInfo => ({
  dataset_id: id, lines: 100, records: 90, malformed: 10, blank: 0, malformed_by_reason: { bad_json: 10 }, truncated: false,
});

export const seqPlan: Plan = {
  steps: [
    {
      op: "sequence", key: "ip", within_minutes: 10,
      first: { conds: [{ field: "event", op: "eq", value: "login_failed" }], min_count: 5 },
      then: { conds: [{ field: "path", op: "prefix", value: "/admin" }] },
    },
  ],
};

export const groupsResult = (keys: string[], lines = [1, 2, 3]): ResultDTO => ({
  kind: "groups", total: keys.length, lines_total: 0, truncated: false, elapsed_ms: 1,
  groups: keys.map((key) => ({ key, count: lines.length, lines, lines_total: lines.length })),
  trace: [{ index: 1, op: "sequence", summary: "step summary", in: 90, out: keys.length, kind: "groups", micros: 500 }],
});

export const rowsResult = (lines: number[], total = lines.length): ResultDTO => ({
  kind: "rows", total, lines, lines_total: total, truncated: total > lines.length, elapsed_ms: 2,
  trace: [{ index: 1, op: "filter", summary: "keep rows where ...", in: 90, out: total, kind: "rows", micros: 100 }],
});

export const quotaBody = { global: { calls: 2, tokens: 600, max_calls: 200, max_tokens: 300000 }, you: { calls: 1, tokens: 300, max_calls: 30, max_tokens: 60000 } };

export type Call = { url: string; body: unknown };
export type Reply = { status?: number; body: unknown };
export type Route = (body: any) => Reply | Promise<Reply>;

/** Installs a fake fetch. Routes may return a promise so tests can control response ordering. */
export function mockFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, body });
      const route = routes[url];
      if (!route) return { ok: false, status: 404, json: async () => ({ error: "no route" }) };
      const r = await route(body);
      const status = r.status ?? 200;
      return { ok: status < 400, status, json: async () => r.body };
    }),
  );
  return calls;
}

export function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

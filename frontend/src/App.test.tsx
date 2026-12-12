import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import type { AskResponse, LoadInfo, Plan, ResultDTO } from "./types";

const loadInfo: LoadInfo = {
  dataset_id: "ds1", lines: 50001, records: 49400, malformed: 600, blank: 20,
  malformed_by_reason: { bad_json: 300, invalid_utf8: 200, line_too_long: 100 }, truncated: false,
};

const plan: Plan = {
  question: "q",
  steps: [
    {
      op: "sequence", key: "ip", within_minutes: 10,
      first: { conds: [{ field: "event", op: "eq", value: "login_failed" }], min_count: 5 },
      then: { conds: [{ field: "path", op: "prefix", value: "/admin" }] },
    },
  ],
};

const result = (n: number, lines = [10, 20, 30], total = 3): ResultDTO => ({
  kind: "groups", total: n, lines_total: 0, truncated: false, elapsed_ms: 3.2,
  groups: Array.from({ length: n }, (_, i) => ({ key: `203.0.113.${10 + i}`, count: 5, lines, lines_total: total, detail: "5 first-stage rows" })),
  trace: [{ index: 1, op: "sequence", summary: "per ip: at least 5 rows where [event eq \"login_failed\"], followed by ...", in: 49400, out: n, kind: "groups", micros: 3200 }],
});

const askResp = (over: Partial<AskResponse> = {}): AskResponse => ({
  plan, source: "ai:groq", degraded: false, sanitized: "Which IPs had 5+ failed logins then hit {PATH_1} within 10 minutes?",
  notes: [], result: result(1), elapsed_ms: 900, ...over,
});

type Call = { url: string; body: unknown };
type Route = (body: any) => { status?: number; body: unknown };

function mockFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      let body: unknown = undefined;
      if (typeof init?.body === "string") body = JSON.parse(init.body);
      calls.push({ url, body });
      const route = routes[url];
      if (!route) return { ok: false, status: 404, json: async () => ({ error: "no route" }) };
      const r = route(body);
      const status = r.status ?? 200;
      return { ok: status < 400, status, json: async () => r.body };
    }),
  );
  return calls;
}

const quotaRoute: Route = () => ({ body: { global: { calls: 1, tokens: 300, max_calls: 200, max_tokens: 300000 }, you: { calls: 1, tokens: 300, max_calls: 30, max_tokens: 60000 } } });

async function loadAndAsk() {
  render(<App />);
  const file = new File(["{}"], "auth.log");
  fireEvent.change(screen.getByLabelText("Log file"), { target: { files: [file] } });
  await screen.findByText(/usable records/);
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which IPs had 5+ failed logins then admin within 10 minutes?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  await screen.findByRole("region", { name: "Execution plan" });
}

afterEach(() => vi.unstubAllGlobals());

describe("LogSentinel UI", () => {
  it("renders the title and blocks asking until a file is loaded", () => {
    mockFetch({});
    render(<App />);
    expect(screen.getByRole("heading", { name: "LogSentinel" })).toBeInTheDocument();
    expect(screen.getByLabelText("Question")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ask" })).toBeDisabled();
  });

  it("loads a file and reports malformed lines exactly", async () => {
    mockFetch({ "/api/load": () => ({ body: loadInfo }), "/api/quota": quotaRoute });
    render(<App />);
    fireEvent.change(screen.getByLabelText("Log file"), { target: { files: [new File(["x"], "a.log")] } });
    const status = await screen.findByText(/usable records/);
    expect(status.textContent).toContain("49,400");
    expect(status.textContent).toContain("600 malformed lines skipped");
    expect(status.textContent).toContain("bad_json: 300");
  });

  it("shows the plan steps, the step trace and the masked text that was sent to the AI", async () => {
    mockFetch({ "/api/load": () => ({ body: loadInfo }), "/api/ask": () => ({ body: askResp() }), "/api/quota": quotaRoute });
    await loadAndAsk();
    expect(screen.getByLabelText("Step 1 first min count")).toHaveValue(5);
    expect(screen.getByLabelText("Step 1 within minutes")).toHaveValue(10);
    expect(screen.getByLabelText("Step 1 first condition 1 value")).toHaveValue("login_failed");
    const info = screen.getByRole("status", { name: "Translation info" });
    expect(info).toHaveTextContent("ai:groq");
    expect(info).toHaveTextContent("{PATH_1}");
    expect(screen.getByText(/per ip: at least 5 rows/)).toBeInTheDocument(); // the step trace
    expect(screen.getByText(/groups? matched/)).toBeInTheDocument();
    expect(await screen.findByLabelText("AI quota")).toHaveTextContent("1/200");
  });

  it("re-runs an edited plan through /api/execute without another AI call", async () => {
    const calls = mockFetch({
      "/api/load": () => ({ body: loadInfo }),
      "/api/ask": () => ({ body: askResp() }),
      "/api/execute": (b) => ({ body: { plan: b.plan, result: result(2) } }),
      "/api/quota": quotaRoute,
    });
    await loadAndAsk();
    fireEvent.change(screen.getByLabelText("Step 1 first min count"), { target: { value: "4" } });
    expect(screen.getByText(/Plan edited, not yet re-run/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Re-run (no AI call)" }));
    await waitFor(() => expect(screen.getByText(/groups matched/).textContent).toContain("2 groups matched"));

    const urls = calls.map((c) => c.url).filter((u) => u !== "/api/quota");
    expect(urls).toEqual(["/api/load", "/api/ask", "/api/execute"]);
    const exec = calls.find((c) => c.url === "/api/execute")!.body as { dataset_id: string; plan: Plan };
    expect(exec.dataset_id).toBe("ds1");
    expect(exec.plan.steps[0].first?.min_count).toBe(4);
    expect(exec.plan.steps[0].within_minutes).toBe(10);
    expect(screen.queryByText(/Plan edited, not yet re-run/)).not.toBeInTheDocument();
  });

  it("lets the analyst edit a condition's operator and value and removes steps", async () => {
    const filterPlan: Plan = { steps: [{ op: "filter", conds: [{ field: "status", op: "gte", value: "500" }] }, { op: "group_count", group_by: "ip" }] };
    const calls = mockFetch({
      "/api/load": () => ({ body: loadInfo }),
      "/api/ask": () => ({ body: askResp({ plan: filterPlan }) }),
      "/api/execute": (b) => ({ body: { plan: b.plan, result: result(1) } }),
      "/api/quota": quotaRoute,
    });
    await loadAndAsk();
    fireEvent.change(screen.getByLabelText("Step 1 condition 1 operator"), { target: { value: "in" } });
    fireEvent.change(screen.getByLabelText("Step 1 condition 1 value"), { target: { value: "500, 502" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove step 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Re-run (no AI call)" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/execute")).toBe(true));
    const sent = calls.find((c) => c.url === "/api/execute")!.body as { plan: Plan };
    expect(sent.plan.steps).toHaveLength(1);
    expect(sent.plan.steps[0].conds?.[0]).toEqual({ field: "status", op: "in", values: ["500", "502"] });
  });

  it("shows the server's validation error inline when an edited plan is rejected", async () => {
    mockFetch({
      "/api/load": () => ({ body: loadInfo }),
      "/api/ask": () => ({ body: askResp() }),
      "/api/execute": () => ({ status: 400, body: { error: "step 1 (sequence): first.min_count must be between 1 and 1000000" } }),
      "/api/quota": quotaRoute,
    });
    await loadAndAsk();
    fireEvent.change(screen.getByLabelText("Step 1 first min count"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Re-run (no AI call)" }));
    expect(await screen.findByText(/first\.min_count must be between/)).toBeInTheDocument();
  });

  it("expands a group to exact line numbers and shows raw lines as inert text", async () => {
    const evil = `{"ip":"203.0.113.10","message":"<script>alert(1)</script> <img src=x onerror=alert(2)> =cmd|' /C calc'!A0"}`;
    const calls = mockFetch({
      "/api/load": () => ({ body: loadInfo }),
      "/api/ask": () => ({ body: askResp() }),
      "/api/rows": () => ({ body: { rows: [{ line: 10, raw: evil }, { line: 20, raw: "plain" }, { line: 30, raw: "x", truncated: true }] } }),
      "/api/quota": quotaRoute,
    });
    const { container } = render(<App />);
    fireEvent.change(screen.getByLabelText("Log file"), { target: { files: [new File(["x"], "a.log")] } });
    await screen.findByText(/usable records/);
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "q" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    const show = await screen.findByRole("button", { name: "Show 3 lines" });
    fireEvent.click(show);
    expect(screen.getByLabelText("Matching line numbers")).toHaveTextContent("Lines: 10, 20, 30");
    fireEvent.click(screen.getByRole("button", { name: "Show raw log lines" }));
    const list = await screen.findByRole("list", { name: "Raw log lines" });
    const first = within(list).getAllByRole("listitem")[0];
    expect(first.querySelector("pre")!.textContent).toBe(evil); // verbatim text...
    expect(container.querySelector("script")).toBeNull(); // ...never parsed as markup
    expect(container.querySelector("img")).toBeNull();
    expect(list).toHaveTextContent("…[truncated]");
    expect(calls.find((c) => c.url === "/api/rows")!.body).toEqual({ dataset_id: "ds1", lines: [10, 20, 30] });
  });

  it("is honest when the evidence list was truncated for display", async () => {
    mockFetch({
      "/api/load": () => ({ body: loadInfo }),
      "/api/ask": () => ({ body: askResp({ result: result(1, [1, 2], 5000) }) }),
      "/api/quota": quotaRoute,
    });
    await loadAndAsk();
    fireEvent.click(screen.getByRole("button", { name: "Show 5000 lines" }));
    expect(screen.getByLabelText("Matching line numbers")).toHaveTextContent("showing 2 of 5000");
  });

  it("warns clearly when the offline fallback produced the plan", async () => {
    mockFetch({
      "/api/load": () => ({ body: loadInfo }),
      "/api/ask": () => ({ body: askResp({ source: "offline", degraded: true, notes: ["groq: HTTP 429", "AI skipped: global calls quota exhausted"] }) }),
      "/api/quota": quotaRoute,
    });
    await loadAndAsk();
    const info = screen.getByRole("status", { name: "Translation info" });
    expect(info).toHaveTextContent("Offline mode");
    expect(info).toHaveTextContent("Check the steps below");
    expect(info).toHaveTextContent("groq: HTTP 429");
  });

  it("shows errors with the attempt log when no plan can be produced", async () => {
    mockFetch({
      "/api/load": () => ({ body: loadInfo }),
      "/api/ask": () => ({ status: 422, body: { error: "the offline translator does not recognise this question", notes: ["groq: HTTP 503"], sanitized: "explain the weather" } }),
      "/api/quota": quotaRoute,
    });
    render(<App />);
    fireEvent.change(screen.getByLabelText("Log file"), { target: { files: [new File(["x"], "a.log")] } });
    await screen.findByText(/usable records/);
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "explain the weather" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("does not recognise");
    expect(alert).toHaveTextContent("groq: HTTP 503");
    expect(screen.queryByRole("region", { name: "Execution plan" })).not.toBeInTheDocument();
  });

  it("reports a network failure instead of hanging", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("failed"); }));
    render(<App />);
    fireEvent.change(screen.getByLabelText("Log file"), { target: { files: [new File(["x"], "a.log")] } });
    expect(await screen.findByText("Could not reach the server")).toBeInTheDocument();
  });
});

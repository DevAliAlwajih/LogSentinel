import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { deferred, groupsResult, loadInfo, mockFetch, quotaBody, seqPlan, type Reply } from "./testUtils";

afterEach(() => vi.unstubAllGlobals());

const upload = (name = "a.log") => fireEvent.change(screen.getByLabelText("Log file"), { target: { files: [new File(["x"], name)] } });
const askQuestion = (q = "top 3 ips by failed logins") => {
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: q } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
};
const askOk = (): Reply => ({ body: { plan: seqPlan, source: "ai:groq", degraded: false, sanitized: "q", notes: [], result: groupsResult(["9.9.9.9"]), elapsed_ms: 5 } });

describe("stale responses never overwrite newer state", () => {
  it("ignores a slow answer that belongs to the previous dataset", async () => {
    const slow = deferred<Reply>();
    let loads = 0;
    const calls = mockFetch({
      "/api/load": () => ({ body: loadInfo(`ds${++loads}`) }),
      "/api/ask": () => slow.promise,
      "/api/quota": () => ({ body: quotaBody }),
    });
    render(<App />);
    upload();
    await screen.findByText(/usable records/);
    askQuestion();
    await waitFor(() => expect(calls.some((c) => c.url === "/api/ask")).toBe(true));
    upload("second.log"); // a new dataset is loaded while the answer is still pending
    await waitFor(() => expect(loads).toBe(2));
    slow.resolve(askOk());
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask" })).toBeEnabled()); // ask finished
    expect(screen.queryByRole("region", { name: "Execution plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Result" })).not.toBeInTheDocument();
    expect(screen.queryByText("9.9.9.9")).not.toBeInTheDocument();
  });

  it("ignores a late error from the previous dataset", async () => {
    const slow = deferred<Reply>();
    let loads = 0;
    mockFetch({
      "/api/load": () => ({ body: loadInfo(`ds${++loads}`) }),
      "/api/ask": () => slow.promise,
      "/api/quota": () => ({ body: quotaBody }),
    });
    render(<App />);
    upload();
    await screen.findByText(/usable records/);
    askQuestion();
    upload("second.log");
    await waitFor(() => expect(loads).toBe(2));
    slow.resolve({ status: 500, body: { error: "provider exploded" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask" })).toBeEnabled());
    expect(screen.queryByText("provider exploded")).not.toBeInTheDocument();
  });

  it("ignores a late re-run result after a new file replaced the dataset", async () => {
    const slowRun = deferred<Reply>();
    let loads = 0;
    mockFetch({
      "/api/load": () => ({ body: loadInfo(`ds${++loads}`) }),
      "/api/ask": () => askOk(),
      "/api/execute": () => slowRun.promise,
      "/api/quota": () => ({ body: quotaBody }),
    });
    render(<App />);
    upload();
    await screen.findByText(/usable records/);
    askQuestion();
    await screen.findByRole("region", { name: "Execution plan" });
    fireEvent.click(screen.getByRole("button", { name: "Re-run (no AI call)" }));
    upload("second.log");
    await waitFor(() => expect(loads).toBe(2));
    await act(async () => {
      slowRun.resolve({ body: { plan: seqPlan, result: groupsResult(["8.8.8.8"]) } });
      await Promise.resolve();
    });
    expect(screen.queryByText("8.8.8.8")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Execution plan" })).not.toBeInTheDocument();
  });

  it("a newer question wins over an older, slower re-run", async () => {
    const slowRun = deferred<Reply>();
    let asks = 0;
    mockFetch({
      "/api/load": () => ({ body: loadInfo() }),
      "/api/ask": () => {
        asks++;
        const r = askOk();
        if (asks === 2) (r.body as { result: unknown }).result = groupsResult(["3.3.3.3"]);
        return r;
      },
      "/api/execute": () => slowRun.promise,
      "/api/quota": () => ({ body: quotaBody }),
    });
    render(<App />);
    upload();
    await screen.findByText(/usable records/);
    askQuestion();
    await screen.findByText("9.9.9.9");
    fireEvent.click(screen.getByRole("button", { name: "Re-run (no AI call)" })); // slow, still pending
    fireEvent.click(screen.getByRole("button", { name: "Ask" })); // newer request
    await screen.findByText("3.3.3.3");
    await act(async () => {
      slowRun.resolve({ body: { plan: seqPlan, result: groupsResult(["1.1.1.1"]) } });
      await Promise.resolve();
    });
    expect(screen.queryByText("1.1.1.1")).not.toBeInTheDocument(); // the stale re-run was discarded
    expect(screen.getByText("3.3.3.3")).toBeInTheDocument();
  });
});

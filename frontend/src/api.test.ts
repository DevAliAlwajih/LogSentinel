import { ApiError, ask, execute, fetchRows, getQuota, loadFile } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const reply = (status: number, body: unknown, jsonThrows = false) =>
  vi.fn(async () => ({ ok: status < 400, status, json: async () => { if (jsonThrows) throw new Error("not json"); return body; } }));

describe("api client", () => {
  it("posts JSON with the right shape", async () => {
    const f = reply(200, { ok: 1 });
    vi.stubGlobal("fetch", f);
    await ask("ds", "hello");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/ask");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ dataset_id: "ds", question: "hello" });
    await execute("ds", { steps: [] });
    await fetchRows("ds", [1, 2]);
    expect(f.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual(["/api/ask", "/api/execute", "/api/rows"]);
  });

  it("uploads the raw file body", async () => {
    const f = reply(200, { dataset_id: "x" });
    vi.stubGlobal("fetch", f);
    const file = new File(["abc"], "a.log");
    await loadFile(file);
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBe(file);
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/octet-stream");
  });

  it("surfaces server errors, notes and the masked question", async () => {
    vi.stubGlobal("fetch", reply(422, { error: "nope", notes: ["a", "b"], sanitized: "masked" }));
    const err = await ask("d", "q").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, message: "nope", notes: ["a", "b"], sanitized: "masked" });
  });

  it("falls back to a generic message for non-JSON error bodies", async () => {
    vi.stubGlobal("fetch", reply(502, null, true));
    await expect(getQuota()).rejects.toMatchObject({ status: 502, message: "Request failed (502)" });
  });

  it("turns network failures into a friendly error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(getQuota()).rejects.toMatchObject({ status: 0, message: "Could not reach the server" });
  });

  it("aborts and reports a timeout when the server hangs", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => {
        init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
      })),
    );
    const p = ask("d", "q").catch((e) => e);
    await vi.advanceTimersByTimeAsync(12_500);
    expect(await p).toMatchObject({ status: 0, message: "The request timed out" });
  });
});

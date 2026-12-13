import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import PlanEditor from "./components/PlanEditor";
import QuotaBadge from "./components/QuotaBadge";
import RawLines from "./components/RawLines";
import ResultView from "./components/ResultView";
import { groupsResult, mockFetch, quotaBody, rowsResult, seqPlan } from "./testUtils";
import type { Plan } from "./types";

afterEach(() => vi.unstubAllGlobals());

function Harness({ initial, onRun = () => {} }: { initial: Plan; onRun?: () => void }) {
  const [plan, setPlan] = useState(initial);
  return (
    <>
      <PlanEditor plan={plan} onChange={setPlan} onRun={onRun} running={false} dirty={false} error="" />
      <pre data-testid="json">{JSON.stringify(plan)}</pre>
    </>
  );
}
const current = (): Plan => JSON.parse(screen.getByTestId("json").textContent!);

describe("PlanEditor", () => {
  it("renders an editor for every step type", () => {
    const plan: Plan = {
      steps: [
        { op: "filter", conds: [{ field: "status", op: "gte", value: "500" }] },
        { op: "group_count", group_by: "ip" },
        { op: "threshold", min: 3, max: 9 },
        { op: "sort_limit", sort_by: "count", desc: true, limit: 7 },
      ],
    };
    render(<Harness initial={plan} />);
    expect(screen.getByLabelText("Step 1 condition 1 field")).toHaveValue("status");
    expect(screen.getByLabelText("Step 2 group by")).toHaveValue("ip");
    expect(screen.getByLabelText("Step 3 min count")).toHaveValue(3);
    expect(screen.getByLabelText("Step 3 max count (0 = none)")).toHaveValue(9);
    expect(screen.getByLabelText("Step 4 sort by")).toHaveValue("count");
    expect(screen.getByLabelText("Step 4 descending")).toBeChecked();
    expect(screen.getByLabelText("Step 4 limit")).toHaveValue(7);
  });

  it("edits sequence parameters and both condition lists", () => {
    render(<Harness initial={seqPlan} />);
    fireEvent.change(screen.getByLabelText("Step 1 within minutes"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Step 1 key"), { target: { value: "user" } });
    fireEvent.change(screen.getByLabelText("Step 1 then condition 1 value"), { target: { value: "/admin/users" } });
    fireEvent.change(screen.getByLabelText("Step 1 first condition 1 operator"), { target: { value: "ne" } });
    const s = current().steps[0];
    expect(s.within_minutes).toBe(30);
    expect(s.key).toBe("user");
    expect(s.then?.conds[0].value).toBe("/admin/users");
    expect(s.first?.conds[0].op).toBe("ne");
    expect(s.first?.min_count).toBe(5); // untouched fields survive edits
  });

  it("adds and removes conditions, and only offers valid operators for the chosen field", () => {
    const plan: Plan = { steps: [{ op: "filter", conds: [{ field: "path", op: "contains", value: "x" }] }] };
    render(<Harness initial={plan} />);
    fireEvent.click(screen.getByRole("button", { name: "+ add condition" }));
    expect(current().steps[0].conds).toHaveLength(2);
    const ops = within(screen.getByLabelText("Step 1 condition 2 operator")).getAllByRole("option").map((o) => o.textContent);
    expect(ops).toContain("eq");
    fireEvent.change(screen.getByLabelText("Step 1 condition 2 field"), { target: { value: "status" } });
    const statusOps = within(screen.getByLabelText("Step 1 condition 2 operator")).getAllByRole("option").map((o) => o.textContent);
    expect(statusOps).toContain("gte");
    expect(statusOps).not.toContain("contains");
    fireEvent.click(screen.getByRole("button", { name: "Remove Step 1 condition 1" }));
    expect(current().steps[0].conds).toHaveLength(1);
    expect(current().steps[0].conds![0].field).toBe("status");
  });

  it("turns comma separated text into values for the 'in' operator", () => {
    const plan: Plan = { steps: [{ op: "filter", conds: [{ field: "user", op: "eq", value: "a" }] }] };
    render(<Harness initial={plan} />);
    fireEvent.change(screen.getByLabelText("Step 1 condition 1 operator"), { target: { value: "in" } });
    fireEvent.change(screen.getByLabelText("Step 1 condition 1 value"), { target: { value: "alice, bob" } });
    expect(current().steps[0].conds![0]).toEqual({ field: "user", op: "in", values: ["alice", "bob"] });
  });

  it("cannot remove the last remaining step", () => {
    render(<Harness initial={seqPlan} />);
    expect(screen.getByRole("button", { name: "Remove step 1" })).toBeDisabled();
  });

  it("disables Re-run while running and shows validation errors", () => {
    render(<PlanEditor plan={seqPlan} onChange={() => {}} onRun={() => {}} running dirty error="step 1: bad" />);
    expect(screen.getByRole("button", { name: "Running…" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("step 1: bad");
  });
});

describe("ResultView", () => {
  it("shows an empty groups result without a table", () => {
    render(<ResultView result={groupsResult([])} datasetId="d" />);
    expect(screen.getByText(/groups matched/).textContent).toContain("0 groups matched");
    expect(screen.queryByRole("table", { name: "" })).toBeTruthy(); // the trace table only
    expect(screen.queryByRole("button", { name: /Show/ })).not.toBeInTheDocument();
  });

  it("renders row results with a toggle and honest truncation note", () => {
    render(<ResultView result={rowsResult([5, 9, 12], 8000)} datasetId="d" />);
    expect(screen.getByText(/rows matched/).textContent).toContain("8000 rows matched");
    expect(screen.getByText(/Only the first lines are listed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show matching lines" }));
    expect(screen.getByLabelText("Matching line numbers")).toHaveTextContent("Lines: 5, 9, 12 … (showing 3 of 8000)");
  });

  it("renders keys and details as inert text", () => {
    const evil = `<img src=x onerror="alert(1)">`;
    const r = groupsResult([evil]);
    r.groups![0].detail = `<script>alert(2)</script>`;
    const { container } = render(<ResultView result={r} datasetId="d" />);
    expect(screen.getByText(evil)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
  });

  it("shows trace rows with in/out counts", () => {
    render(<ResultView result={groupsResult(["1.1.1.1"])} datasetId="d" />);
    const row = screen.getByText("step summary").closest("tr")!;
    expect(row).toHaveTextContent("90");
    expect(row).toHaveTextContent("0.5");
  });
});

describe("RawLines", () => {
  const lines = Array.from({ length: 45 }, (_, i) => i + 1);

  it("pages through raw lines 20 at a time", async () => {
    const calls = mockFetch({
      "/api/rows": (b) => ({ body: { rows: b.lines.map((n: number) => ({ line: n, raw: `raw-${n}` })) } }),
    });
    render(<RawLines datasetId="d" lines={lines} />);
    fireEvent.click(screen.getByRole("button", { name: "Show raw log lines" }));
    await screen.findByText("raw-20");
    expect((calls[0].body as { lines: number[] }).lines).toEqual(lines.slice(0, 20));
    fireEvent.click(screen.getByRole("button", { name: "Show more (25 left)" }));
    await screen.findByText("raw-40");
    fireEvent.click(screen.getByRole("button", { name: "Show more (5 left)" }));
    await screen.findByText("raw-45");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(45);
  });

  it("reports a failed fetch and allows retry", async () => {
    let n = 0;
    mockFetch({
      "/api/rows": (b) => (n++ === 0 ? { status: 404, body: { error: "unknown dataset: load a file first" } } : { body: { rows: b.lines.map((l: number) => ({ line: l, raw: "ok" })) } }),
    });
    render(<RawLines datasetId="d" lines={[1, 2]} />);
    fireEvent.click(screen.getByRole("button", { name: "Show raw log lines" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("unknown dataset");
    fireEvent.click(screen.getByRole("button", { name: "Show raw log lines" }));
    await waitFor(() => expect(screen.getAllByText("ok")).toHaveLength(2));
  });
});

describe("QuotaBadge", () => {
  it("shows shared and personal usage, and renders nothing without data", () => {
    const { container, rerender } = render(<QuotaBadge quota={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QuotaBadge quota={quotaBody} />);
    expect(screen.getByLabelText("AI quota")).toHaveTextContent("2/200 calls");
    expect(screen.getByLabelText("AI quota")).toHaveTextContent("you: 1/30 calls");
  });
});

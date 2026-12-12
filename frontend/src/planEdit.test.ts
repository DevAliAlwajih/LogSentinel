import { clone, condText, opsFor, removeStep, replaceStep, toInt, updateCond } from "./planEdit";
import type { Plan } from "./types";

describe("planEdit", () => {
  it("offers only operators the server accepts for each field", () => {
    expect(opsFor("status")).toContain("gte");
    expect(opsFor("status")).not.toContain("contains");
    expect(opsFor("ts")).not.toContain("regex");
    expect(opsFor("ip")).toContain("cidr");
    expect(opsFor("path")).not.toContain("cidr");
  });

  it("converts between value and values when switching to/from 'in'", () => {
    const c = updateCond({ field: "user", op: "eq", value: "alice" }, { op: "in" });
    expect(c).toEqual({ field: "user", op: "in", values: ["alice"] });
    const typed = updateCond(c, { text: "a, b ,, c" });
    expect(typed.values).toEqual(["a", "b", "c"]);
    expect(updateCond(typed, { op: "eq" })).toEqual({ field: "user", op: "eq", value: "a, b, c" });
    expect(condText(typed)).toBe("a, b, c");
  });

  it("resets an operator that is invalid for the new field", () => {
    const c = updateCond({ field: "path", op: "contains", value: "x" }, { field: "status" });
    expect(opsFor("status")).toContain(c.op);
    expect(c.field).toBe("status");
  });

  it("edits plans immutably", () => {
    const p: Plan = { steps: [{ op: "threshold", min: 5 }, { op: "sort_limit", sort_by: "count", limit: 3 }] };
    const snapshot = clone(p);
    const q = replaceStep(p, 0, { op: "threshold", min: 9 });
    expect(q.steps[0].min).toBe(9);
    expect(p).toEqual(snapshot);
    expect(removeStep(p, 1).steps).toHaveLength(1);
    expect(p).toEqual(snapshot);
  });

  it("parses integers defensively", () => {
    expect(toInt("12")).toBe(12);
    expect(toInt("")).toBe(0);
    expect(toInt("abc")).toBe(0);
  });
});

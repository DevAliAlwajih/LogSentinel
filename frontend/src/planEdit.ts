import type { Cond, Plan, Step } from "./types";

export const FIELDS = ["ts", "ip", "user", "event", "method", "path", "status", "message"];
export const GROUP_FIELDS = ["ip", "user", "event", "method", "path", "status"];

const TEXT_OPS = ["eq", "ne", "contains", "prefix", "suffix", "in", "regex"];

/** Operators the server accepts for a field (mirrors internal/plan). */
export function opsFor(field: string): string[] {
  switch (field) {
    case "status":
      return ["eq", "ne", "gt", "gte", "lt", "lte", "in"];
    case "ts":
      return ["eq", "gt", "gte", "lt", "lte"];
    case "ip":
      return [...TEXT_OPS, "cidr"];
    default:
      return TEXT_OPS;
  }
}

export function newCond(): Cond {
  return { field: "event", op: "eq", value: "login_failed" };
}

/** Returns a copy of c with the given field/op/value change applied, keeping value/values consistent. */
export function updateCond(c: Cond, patch: Partial<{ field: string; op: string; text: string }>): Cond {
  const field = patch.field ?? c.field;
  let op = patch.op ?? c.op;
  if (!opsFor(field).includes(op)) op = opsFor(field)[0];
  const current = c.op === "in" ? (c.values ?? []).join(", ") : (c.value ?? "");
  const text = patch.text ?? current;
  if (op === "in") {
    return { field, op, values: text.split(",").map((s) => s.trim()).filter(Boolean) };
  }
  return { field, op, value: text };
}

export function condText(c: Cond): string {
  return c.op === "in" ? (c.values ?? []).join(", ") : (c.value ?? "");
}

export const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function replaceStep(plan: Plan, index: number, step: Step): Plan {
  return { ...plan, steps: plan.steps.map((s, i) => (i === index ? step : s)) };
}

export function removeStep(plan: Plan, index: number): Plan {
  return { ...plan, steps: plan.steps.filter((_, i) => i !== index) };
}

export function toInt(text: string): number {
  const n = Number.parseInt(text, 10);
  return Number.isFinite(n) ? n : 0;
}

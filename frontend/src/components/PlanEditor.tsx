import type { Cond, Plan, Step } from "../types";
import { FIELDS, GROUP_FIELDS, condText, newCond, opsFor, removeStep, replaceStep, toInt, updateCond } from "../planEdit";

interface Props {
  plan: Plan;
  onChange: (p: Plan) => void;
  onRun: () => void;
  running: boolean;
  dirty: boolean;
  error: string;
}

function CondRow({ c, label, onChange, onRemove }: { c: Cond; label: string; onChange: (c: Cond) => void; onRemove: () => void }) {
  return (
    <div className="cond">
      <select aria-label={`${label} field`} value={c.field} onChange={(e) => onChange(updateCond(c, { field: e.target.value }))}>
        {FIELDS.map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
      <select aria-label={`${label} operator`} value={c.op} onChange={(e) => onChange(updateCond(c, { op: e.target.value }))}>
        {opsFor(c.field).map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
      <input
        aria-label={`${label} value`}
        value={condText(c)}
        placeholder={c.op === "in" ? "a, b, c" : "value"}
        onChange={(e) => onChange(updateCond(c, { text: e.target.value }))}
      />
      <button type="button" aria-label={`Remove ${label}`} onClick={onRemove}>
        ✕
      </button>
    </div>
  );
}

function CondList({ conds, label, onChange }: { conds: Cond[]; label: string; onChange: (c: Cond[]) => void }) {
  return (
    <div className="condlist">
      {conds.map((c, i) => (
        <CondRow
          key={i}
          c={c}
          label={`${label} condition ${i + 1}`}
          onChange={(n) => onChange(conds.map((x, j) => (j === i ? n : x)))}
          onRemove={() => onChange(conds.filter((_, j) => j !== i))}
        />
      ))}
      <button type="button" className="link" onClick={() => onChange([...conds, newCond()])}>
        + add condition
      </button>
    </div>
  );
}

function Num({ label, value, onChange }: { label: string; value: number | undefined; onChange: (n: number) => void }) {
  return (
    <label>
      {label}
      <input type="number" min={0} aria-label={label} value={value ?? 0} onChange={(e) => onChange(toInt(e.target.value))} />
    </label>
  );
}

function Pick({ label, value, options, onChange }: { label: string; value: string | undefined; options: string[]; onChange: (v: string) => void }) {
  return (
    <label>
      {label}
      <select aria-label={label} value={value ?? options[0]} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}

function StepBody({ s, n, set }: { s: Step; n: number; set: (s: Step) => void }) {
  const p = `Step ${n}`;
  switch (s.op) {
    case "filter":
      return <CondList conds={s.conds ?? []} label={`${p}`} onChange={(conds) => set({ ...s, conds })} />;
    case "group_count":
      return <Pick label={`${p} group by`} value={s.group_by} options={GROUP_FIELDS} onChange={(group_by) => set({ ...s, group_by })} />;
    case "threshold":
      return (
        <div className="row">
          <Num label={`${p} min count`} value={s.min} onChange={(min) => set({ ...s, min })} />
          <Num label={`${p} max count (0 = none)`} value={s.max} onChange={(max) => set({ ...s, max })} />
        </div>
      );
    case "sequence":
      return (
        <div>
          <Pick label={`${p} key`} value={s.key} options={GROUP_FIELDS} onChange={(key) => set({ ...s, key })} />
          <fieldset>
            <legend>First: needs at least</legend>
            <Num
              label={`${p} first min count`}
              value={s.first?.min_count}
              onChange={(min_count) => set({ ...s, first: { conds: s.first?.conds ?? [], min_count } })}
            />
            <CondList
              conds={s.first?.conds ?? []}
              label={`${p} first`}
              onChange={(conds) => set({ ...s, first: { ...(s.first ?? {}), conds, min_count: s.first?.min_count } })}
            />
          </fieldset>
          <fieldset>
            <legend>Then: followed by</legend>
            <CondList conds={s.then?.conds ?? []} label={`${p} then`} onChange={(conds) => set({ ...s, then: { conds } })} />
          </fieldset>
          <Num label={`${p} within minutes`} value={s.within_minutes} onChange={(within_minutes) => set({ ...s, within_minutes })} />
        </div>
      );
    case "sort_limit":
      return (
        <div className="row">
          <Pick label={`${p} sort by`} value={s.sort_by} options={["count", "key", "ts"]} onChange={(sort_by) => set({ ...s, sort_by })} />
          <label>
            <input type="checkbox" aria-label={`${p} descending`} checked={!!s.desc} onChange={(e) => set({ ...s, desc: e.target.checked })} />
            descending
          </label>
          <Num label={`${p} limit`} value={s.limit} onChange={(limit) => set({ ...s, limit })} />
        </div>
      );
  }
}

export default function PlanEditor({ plan, onChange, onRun, running, dirty, error }: Props) {
  return (
    <section aria-label="Execution plan">
      <h2>Execution plan</h2>
      <p className="hint">These are the exact steps that run over every row. Edit any value and re-run: no AI call is made.</p>
      <ol className="steps">
        {plan.steps.map((s, i) => (
          <li key={i} className="card">
            <header>
              <strong>{s.op}</strong>
              <button type="button" aria-label={`Remove step ${i + 1}`} onClick={() => onChange(removeStep(plan, i))} disabled={plan.steps.length === 1}>
                Remove step
              </button>
            </header>
            <StepBody s={s} n={i + 1} set={(ns) => onChange(replaceStep(plan, i, ns))} />
          </li>
        ))}
      </ol>
      {error && (
        <p role="alert" className="err">
          {error}
        </p>
      )}
      <button type="button" className={dirty ? "primary" : ""} onClick={onRun} disabled={running}>
        {running ? "Running…" : "Re-run (no AI call)"}
      </button>
      {dirty && <span className="hint"> Plan edited, not yet re-run.</span>}
    </section>
  );
}

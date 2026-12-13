import { useCallback, useRef, useState } from "react";
import { ApiError, ask, execute, getQuota } from "./api";
import AskBar from "./components/AskBar";
import LoadPanel from "./components/LoadPanel";
import PlanEditor from "./components/PlanEditor";
import QuotaBadge from "./components/QuotaBadge";
import ResultView from "./components/ResultView";
import type { AskResponse, LoadInfo, Plan, QuotaInfo, ResultDTO } from "./types";

type Meta = Pick<AskResponse, "source" | "degraded" | "sanitized" | "notes">;

export default function App() {
  const [info, setInfo] = useState<LoadInfo | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [result, setResult] = useState<ResultDTO | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<{ message: string; notes: string[] } | null>(null);
  const [runError, setRunError] = useState("");
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  // Every load/ask/run bumps this; a response is applied only if nothing newer started meanwhile,
  // so a slow old answer can never overwrite the current dataset's state.
  const gen = useRef(0);

  const refreshQuota = useCallback(() => {
    getQuota().then(setQuota).catch(() => undefined);
  }, []);

  const onAsk = async (question: string) => {
    if (!info) return;
    const mine = ++gen.current;
    setAsking(true);
    setError(null);
    setRunError("");
    try {
      const r = await ask(info.dataset_id, question);
      if (mine !== gen.current) return;
      setPlan(r.plan);
      setResult(r.result);
      setMeta({ source: r.source, degraded: r.degraded, sanitized: r.sanitized, notes: r.notes });
      setDirty(false);
    } catch (e) {
      if (mine !== gen.current) return;
      const err = e instanceof ApiError ? e : new ApiError(0, "Unexpected error");
      setError({ message: err.message, notes: err.notes });
      if (err.sanitized) setMeta({ source: "none", degraded: false, sanitized: err.sanitized, notes: err.notes });
    } finally {
      setAsking(false);
      refreshQuota();
    }
  };

  const onRun = async () => {
    if (!info || !plan) return;
    const mine = ++gen.current;
    setRunning(true);
    setRunError("");
    try {
      const r = await execute(info.dataset_id, plan);
      if (mine !== gen.current) return;
      setPlan(r.plan);
      setResult(r.result);
      setDirty(false);
    } catch (e) {
      if (mine !== gen.current) return;
      setRunError(e instanceof ApiError ? e.message : "Unexpected error");
    } finally {
      setRunning(false);
    }
  };

  return (
    <main>
      <h1>LogSentinel</h1>
      <p className="hint">Zero-leak AI log investigation: the AI only translates your question into steps; every number is computed locally over all rows.</p>
      <QuotaBadge quota={quota} />
      <LoadPanel
        info={info}
        onLoaded={(i) => {
          gen.current++;
          setInfo(i);
          setPlan(null);
          setResult(null);
          setMeta(null);
          setError(null);
          refreshQuota();
        }}
      />
      <AskBar disabled={!info} busy={asking} onAsk={onAsk} />

      {error && (
        <div role="alert" className="err box">
          <strong>{error.message}</strong>
          {error.notes.length > 0 && (
            <ul>
              {error.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {meta && meta.source !== "none" && (
        <div className={meta.degraded ? "box warn" : "box"} role="status" aria-label="Translation info">
          {meta.degraded ? (
            <p>
              <strong>Offline mode:</strong> the AI was unavailable, so a built-in rule-based translator produced this plan. Check the steps below.
            </p>
          ) : (
            <p>
              Plan produced by <strong>{meta.source}</strong>.
            </p>
          )}
          <p>
            Sent to AI (masked): <code>{meta.sanitized}</code>
          </p>
          {meta.notes.length > 0 && (
            <details>
              <summary>Attempt log</summary>
              <ul>
                {meta.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {plan && (
        <PlanEditor
          plan={plan}
          onChange={(p) => {
            setPlan(p);
            setDirty(true);
          }}
          onRun={onRun}
          running={running}
          dirty={dirty}
          error={runError}
        />
      )}
      {result && info && <ResultView result={result} datasetId={info.dataset_id} />}
    </main>
  );
}

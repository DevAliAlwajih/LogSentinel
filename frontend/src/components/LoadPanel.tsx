import { useRef, useState } from "react";
import { ApiError, loadFile } from "../api";
import type { LoadInfo } from "../types";

export default function LoadPanel({ info, onLoaded }: { info: LoadInfo | null; onLoaded: (i: LoadInfo) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError("");
    try {
      onLoaded(await loadFile(f));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Upload failed");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <section aria-label="Dataset">
      <h2>1. Load logs</h2>
      <label className="file">
        Log file (JSONL / CSV, mixed is fine)
        <input ref={input} type="file" aria-label="Log file" disabled={busy} onChange={(e) => onFile(e.target.files?.[0])} />
      </label>
      {busy && <p role="status">Parsing…</p>}
      {error && (
        <p role="alert" className="err">
          {error}
        </p>
      )}
      {info && (
        <p role="status" className="summary">
          Loaded <strong>{info.records.toLocaleString()}</strong> usable records from {info.lines.toLocaleString()} lines.{" "}
          {info.malformed > 0 && (
            <span>
              {info.malformed.toLocaleString()} malformed line{info.malformed === 1 ? "" : "s"} skipped (
              {Object.entries(info.malformed_by_reason)
                .map(([k, v]) => `${k}: ${v}`)
                .join(", ")}
              ).
            </span>
          )}
          {info.truncated && <span className="warn"> Load stopped early ({info.truncated_why}).</span>}
        </p>
      )}
    </section>
  );
}

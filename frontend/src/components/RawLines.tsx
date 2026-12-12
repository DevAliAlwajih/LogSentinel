import { useState } from "react";
import { ApiError, fetchRows } from "../api";
import type { RawRow } from "../types";

const PAGE = 20;

/** Shows raw log lines on demand. Content is untrusted data and is only ever rendered as text. */
export default function RawLines({ datasetId, lines }: { datasetId: string; lines: number[] }) {
  const [rows, setRows] = useState<RawRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadMore = async () => {
    setBusy(true);
    setError("");
    try {
      const next = lines.slice(rows.length, rows.length + PAGE);
      const res = await fetchRows(datasetId, next);
      setRows((r) => [...r, ...res.rows]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load raw lines");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="raw">
      {rows.length > 0 && (
        <ol className="rawlist" aria-label="Raw log lines">
          {rows.map((r) => (
            <li key={r.line}>
              <span className="lineno">line {r.line}</span>
              <pre>
                {r.raw}
                {r.truncated ? " …[truncated]" : ""}
              </pre>
            </li>
          ))}
        </ol>
      )}
      {error && <p role="alert" className="err">{error}</p>}
      {rows.length < lines.length && (
        <button type="button" onClick={loadMore} disabled={busy}>
          {busy ? "Loading…" : rows.length === 0 ? "Show raw log lines" : `Show more (${lines.length - rows.length} left)`}
        </button>
      )}
    </div>
  );
}

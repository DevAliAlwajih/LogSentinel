import { useState } from "react";
import type { GroupDTO, ResultDTO } from "../types";
import RawLines from "./RawLines";

function LineList({ datasetId, lines, total }: { datasetId: string; lines: number[]; total: number }) {
  return (
    <div className="evidence">
      <p className="lines" aria-label="Matching line numbers">
        Lines: {lines.join(", ")}
        {total > lines.length ? ` … (showing ${lines.length} of ${total})` : ""}
      </p>
      <RawLines datasetId={datasetId} lines={lines} />
    </div>
  );
}

function GroupRow({ g, datasetId }: { g: GroupDTO; datasetId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr>
        <td className="mono">{g.key === "" ? "(empty)" : g.key}</td>
        <td>{g.count}</td>
        <td className="detail">{g.detail}</td>
        <td>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"} {g.lines_total} line{g.lines_total === 1 ? "" : "s"}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={4}>
            <LineList datasetId={datasetId} lines={g.lines} total={g.lines_total} />
          </td>
        </tr>
      )}
    </>
  );
}

export default function ResultView({ result, datasetId }: { result: ResultDTO; datasetId: string }) {
  const [showRows, setShowRows] = useState(false);
  return (
    <section aria-label="Result">
      <h2>Result</h2>
      <h3>How it was computed</h3>
      <table className="trace">
        <thead>
          <tr>
            <th>#</th>
            <th>Step</th>
            <th>In</th>
            <th>Out</th>
            <th>ms</th>
          </tr>
        </thead>
        <tbody>
          {result.trace.map((t) => (
            <tr key={t.index}>
              <td>{t.index}</td>
              <td>{t.summary}</td>
              <td>{t.in}</td>
              <td>{t.out}</td>
              <td>{(t.micros / 1000).toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {result.kind === "groups" ? (
        <>
          <p className="summary">
            <strong>{result.total}</strong> group{result.total === 1 ? "" : "s"} matched (computed in {result.elapsed_ms.toFixed(1)} ms over all rows).
            {result.truncated && " Output was truncated for display; totals are exact."}
          </p>
          {result.total > 0 && (
            <table className="groups">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Count</th>
                  <th>Detail</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {(result.groups ?? []).map((g) => (
                  <GroupRow key={g.key} g={g} datasetId={datasetId} />
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : (
        <>
          <p className="summary">
            <strong>{result.total}</strong> row{result.total === 1 ? "" : "s"} matched (computed in {result.elapsed_ms.toFixed(1)} ms).
            {result.truncated && " Only the first lines are listed; the total is exact."}
          </p>
          {result.total > 0 && (
            <>
              <button type="button" aria-expanded={showRows} onClick={() => setShowRows(!showRows)}>
                {showRows ? "Hide" : "Show"} matching lines
              </button>
              {showRows && <LineList datasetId={datasetId} lines={result.lines ?? []} total={result.lines_total} />}
            </>
          )}
        </>
      )}
    </section>
  );
}

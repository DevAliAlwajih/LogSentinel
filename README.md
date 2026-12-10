# LogSentinel — Zero-Leak AI Log Investigation Console

Go (stdlib only) backend + React/TypeScript frontend. An analyst loads 50k+ rows of mixed
JSONL/CSV auth/server logs and asks questions in plain English. The AI only ever translates the
question into a **query plan**; all computation happens locally and deterministically in Go.

## Core idea

```
question ─► local sanitizer ─► AI provider ─► Query Plan (JSON)
                                                  │
                               strict validator (whitelist, limits)
                                                  │
                       deterministic Go engine over ALL rows
                                                  │
              result + exact source line numbers ─► React UI
                                                  │
        analyst edits steps ─► POST /api/execute (no AI call, instant)
```

## Zero raw data to AI

The prompt contains only: the sanitized question, the field whitelist, and the step-type grammar.
No log rows, no values from the file, no samples, no statistics. Literals in the question
(IPs, emails, quoted strings) are swapped for placeholders (`{IP_1}`) before sending and restored
locally. Malicious text inside logs cannot prompt-inject the model because it never reaches it.

## Components

| Package | Responsibility |
|---|---|
| `internal/ingest` | Streaming JSONL/CSV reader with bounded line length, exact malformed-line accounting (invalid UTF-8, bad JSON/CSV/IP/timestamp are counted, never fatal), field/time normalisation, keeps the **original line number** per record |
| `internal/engine` | Executes plan steps: `filter`, `group_count`, `threshold`, `sequence` (A then B within window per key), `sort_limit`; every step returns supporting line numbers |
| `internal/plan` | Plan DSL, strict decoding, whitelists, size limits |
| `internal/ai` (Day 2) | Provider interface (Gemini, Groq, OpenRouter), 8 s total deadline, failover, local rule-based fallback |
| `internal/quota` (Day 2) | Shared call/token budget with atomic reserve → commit/refund |
| `cmd/gen` | Deterministic 50k-row dataset generator (seeded, hostile content included) |

## Query plan DSL (what the AI produces, what the analyst edits)

A plan is an ordered pipeline. Rows flow through `filter`; `group_count` / `sequence` turn rows into groups;
`threshold` filters groups; `sort_limit` orders and trims. Every step is validated (field/op whitelists,
type checks, size limits, rows-vs-groups data flow) before it can run.

```json
{"steps":[{"op":"sequence","key":"ip",
  "first":{"conds":[{"field":"event","op":"eq","value":"login_failed"}],"min_count":5},
  "then":{"conds":[{"field":"path","op":"prefix","value":"/admin"}]},
  "within_minutes":10}]}
```

Sequence semantics (exact and order-independent): a key matches when some `then` row is preceded by at least
`min_count` `first` rows of the same key within the previous `within_minutes` (inclusive), ordered by
(timestamp, original line). Result lines are the supporting `first` rows plus every qualifying `then` row.
String comparisons are case-insensitive; regexes use Go RE2 (linear time, length-capped).

Performance: the 10-minute sequence question over the 50,000-row sample runs in about 4 ms
(`go test -bench Sequence50k ./internal/engine`), so re-running an edited plan is instant.

## Status

- Day 1: repo + README, dataset generator, ingest, plan DSL, execution engine with tests (this commit series).
- Day 2: AI translation/recovery layer, quota/safety controls, React investigation UI.
- Day 3: adversarial and concurrency tests, UI tests, cleanup.

## Security notes

- API keys come from environment variables; `.env` is git-ignored.
- Lines longer than the cap are counted as malformed, never buffered unbounded.
- UI renders all log text as plain text (no `dangerouslySetInnerHTML`).

## Development

```
make gen     # generate data/sample.log (50,000 rows, seed 42)
make check   # go vet + go test -race ./... + npm test
```

Every commit on `main` must pass `make check`.

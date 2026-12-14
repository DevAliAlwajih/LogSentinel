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
| `internal/ai` | Question masking, fixed no-data prompt, Gemini/Groq/OpenRouter adapters (`net/http`), 8 s total deadline, failover, one repair retry, circuit breaker, plan cache, offline rule-based fallback |
| `internal/quota` | Shared + per-user call/token budget; atomic reserve → commit/release under one mutex |
| `internal/api` | JSON API: `/api/load`, `/api/ask`, `/api/execute` (no AI), `/api/rows` (raw lines), `/api/quota`; size limits, panic recovery, security headers |
| `frontend/` | React + TypeScript console: editable step cards, instant re-run, trace, evidence line numbers, raw lines rendered as inert text |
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

- Day 1 (done): repo + README, dataset generator, ingest, plan DSL, execution engine with tests.
- Day 2 (done): AI translation/recovery layer, quota/safety controls, HTTP API, React investigation UI.
- Day 3 (done, code freeze): adversarial + concurrency tests, fuzzing, UI tests, hardening, cleanup, CI.

## Security notes

- API keys come from environment variables; `.env` is git-ignored.
- Lines longer than the cap are counted as malformed, never buffered unbounded.
- UI renders all log text as plain text (no `dangerouslySetInnerHTML`).

## How the zero-leak guarantee works

1. `internal/ai` is the only code that talks to a provider, and it never receives log data: its inputs are the
   fixed system prompt and the analyst's *question*. Tests capture the real HTTP request bodies and assert that
   no literal from the question (IP, email, quoted text, path, token) appears, including in repair retries.
2. Literals in the question are masked (`{IP_1}`, `{STR_1}`, `{PATH_1}`, ...), an unterminated quote masks the rest of
   the text, and placeholders are restored locally in the model's JSON. Unknown placeholders are rejected.
3. Model output is untrusted: it must pass `plan.Decode` (strict, whitelisted, size-limited) or it is discarded.
4. Validation errors sent back for the repair retry are masked too.

## Time and quota budgets

- `/api/ask` has a hard 8 s cap. The translator spends at most 7 s (3.5 s per provider attempt, failover in order),
  keeping time for the local fallback and execution. If every provider fails, hangs or is out of quota, the offline
  rule-based translator answers common questions and the UI says so.
- Quota: every AI call first reserves its worst-case tokens atomically (global + per user). Calls rejected before
  processing are released; timeouts stay charged. Per-user identity is the TCP peer address, not a header.

## Running

```
cp .env            # add your keys (never commit .env)
cd frontend && npm install && npm run build && cd ..
go run ./cmd/server -static frontend/dist -data data/sample.log   # http://127.0.0.1:8080
# development: go run ./cmd/server  and  cd frontend && npm run dev
```

Without any API key the server runs in offline mode (rule-based translator only).
The API has no authentication: keep it on localhost or behind a trusted proxy.

## Testing strategy

| Layer | What is proven |
|---|---|
| Engine | Output equals ground truth on the 50k dataset; equals an independent O(n^2) reference on 300 random datasets with timestamp ties; order-independent; safe under 32 concurrent runs on shared data |
| Ingest | Fuzzed: any bytes in, every line accounted for exactly once, ascending line numbers, bounded valid fields |
| Plan | Fuzzed: anything accepted re-validates and round-trips; every validated plan runs on the engine without error |
| Masking | Property test (random IPs, e-mails, tokens, paths, unicode phrases, odd punctuation) captures real provider request bodies, including repair retries, and asserts no literal ever appears; fuzzed invariants |
| Quota | 2000 racing reservations grant exactly the budget; mixed commit/release churn never breaks `used <= limit` |
| AI layer | Failover, per-attempt and total 8 s caps, hanging/slow/erroring/garbage/oversized providers, provider panics, cancelled requests, circuit breaker, cache |
| API | Slowloris, pathological JSON, upload cap, eviction races, client disconnects, 200-request mixed-failure storm within the budget |
| UI | Editing every step type, no-AI re-run, trace, evidence and raw lines as inert text, paging, API errors/timeouts, stale-response races |

Bugs found by this suite and fixed: adjacent quoted literals escaped masking; placeholder restore depended on map order;
unterminated quotes exposed text; a panicking provider leaked its quota reservation; UI showed stale answers.

`make fuzz` runs every fuzz target for 30 s (`FUZZTIME=5m make fuzz` for longer).

## Known limits

- No authentication and per-user quota is keyed by TCP peer address (all users behind one proxy share it).
- Free-tier model names and limits change. If a provider answers `HTTP 404 (...)` the Attempt log shows its own reason (usually a retired model); override with `GROQ_MODEL`, `GEMINI_MODEL`, `OPENROUTER_MODEL`. Defaults: `openai/gpt-oss-120b`, `gemini-3.8-flash`, `google/gemma-4-26b-a4b-it:free`.
- Everything is held in memory (default: 4 datasets, 1 GiB total, 256 MiB per upload).
- The offline translator understands a small set of question patterns only.

## Development

```
make gen     # generate data/sample.log (50,000 rows, seed 42)
make check   # go vet + go test -race ./... + npm test
```

Every commit on `main` must pass `make check`.

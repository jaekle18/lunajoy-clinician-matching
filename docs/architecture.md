# Architecture

One Cloudflare Pages project serves both the web page and the API from the same address. The API routes are Pages Functions written in TypeScript; they call a matching engine made of pure functions, read the clinician directory and the settings through one data module, and write the audit log and the bookings to a D1 (SQLite) database.

## Components and data flow

```mermaid
flowchart LR
  patient["Patient browser<br/>React + Vite page (web/)"]
  care["Care team<br/>(reviewer key)"]
  subgraph cf["Cloudflare Pages"]
    site["Static page (dist/)"]
    subgraph fn["Pages Functions (functions/)"]
      rMatch["POST /match"]
      rExplain["GET, POST /match/explain"]
      rClin["GET /clinicians"]
      rBook["POST /book"]
      rReset["POST /book/reset"]
      rAudit["GET /audit"]
      rMeta["GET /meta"]
      rHealth["GET /health"]
    end
    run["One match, end to end<br/>src/server/run.ts"]
    engine["Matching engine<br/>src/engine/match.ts<br/>pure functions, no I/O"]
    dataSeam["Data source<br/>src/server/data.ts"]
    sched["Mock scheduler<br/>src/server/scheduling.ts"]
    store["Store<br/>src/server/store.ts"]
  end
  files[("data/clinicians.json<br/>data/settings.json")]
  d1[("D1 (SQLite)<br/>match_log, assignments, booking_log")]
  patient --> site
  patient --> rMeta
  patient --> rMatch
  patient --> rBook
  care --> rAudit
  care --> rReset
  care --> rClin
  care --> rMatch
  rMatch --> run
  rExplain --> run
  run --> engine
  run --> dataSeam
  run --> store
  rClin --> dataSeam
  rClin --> store
  rMeta --> dataSeam
  rBook --> dataSeam
  rBook --> sched
  rBook --> store
  sched --> engine
  rAudit --> store
  rReset --> store
  rHealth --> engine
  rHealth --> dataSeam
  rHealth --> store
  dataSeam --> files
  store --> d1
```

| Component | Where | Job |
|---|---|---|
| Web page | `web/` (built into `dist/`) | The patient intake and the ranked results; a care-team view with the score breakdown and the audit log. |
| API routes | `functions/` | One file per route. Each answers JSON for any method, errors included (`src/server/http.ts`). |
| One match, end to end | `src/server/run.ts` | Validates the intake, reads the bookings inside the booking window (7 days; one hour on the live demo), runs the engine, writes the audit row. |
| Matching engine | `src/engine/match.ts`, `time.ts`, `types.ts` | Hard rules, wishes, scoring, ranking, explanations. No I/O: the clock, the data and the booking counts are passed in, so the tests can fix them. |
| Data source | `src/server/data.ts` | The one place that loads the clinician directory and the settings. Today: the JSON files bundled with the app. |
| Store | `src/server/store.ts` | The audit log and the bookings, in D1 when the database binding exists, in memory otherwise (tests). |
| Mock scheduler | `src/server/scheduling.ts` | Books a clinician's next free opening. A real scheduler would implement the same interface. |
| Database | `migrations/` | Three tables: `match_log` (every match outcome), `assignments` (bookings, which feed load and availability) and `booking_log` (every booking with the match it came from, never cleared). |

A match, step by step:

1. The page loads the form's lists from GET /meta (states, languages, insurers, clinical needs, time slots, all read from the data).
2. The patient submits the intake to POST /match.
3. `runMatch` validates it. An invalid intake gets a 400 answer naming the field, and an audit row with status "invalid".
4. `runMatch` counts each clinician's bookings inside the booking window from the `assignments` table: 7 days, or the hours the deployment sets in `BOOKING_WINDOW_HOURS` (the live demo sets 1, so one visitor's booking does not change what others see for a week).
5. The engine applies the hard rules and the wishes, scores, ranks and explains (see [matching-logic.md](matching-logic.md)).
6. `runMatch` writes one audit row: the time, the rules version, the status, the structured intake, the ranked clinician ids with their scores, and which wishes were relaxed.
7. The page shows the ranked cards. Pressing Book calls POST /book with the match id, which takes the clinician's next free opening, writes one row to `assignments` and one to `booking_log`. That row is what moves the clinician's load and next opening for the booking window; looking at results never writes to it.

The care-team view sends the reviewer key in the `x-reviewer-key` header (a `?key=` query parameter also works, for opening GET /audit in a browser). With the key, POST /match adds the score breakdown to each result, GET /clinicians adds each clinician's bookings and load ratio, and GET /audit opens. GET /health runs example 1 with bookings left out, plus one database read, and answers 200 only when both are right; it is meant for an uptime monitor. On a run with no database bound (some local runs), it reports `"database": "memory"` and judges the fixed match alone.

## Tech stack and why

| Choice | Why |
|---|---|
| Cloudflare Pages + Pages Functions, in TypeScript | The challenge asks for a backend in "FastAPI, Node.js, or similar"; Pages Functions run JavaScript the same way. One project serves the page and the API from one address, so the page needs no cross-site setup, and one deploy updates both. |
| D1 (SQLite) for the audit log and the bookings | The challenge allows "JSON, SQLite, or in-memory". The audit log and the bookings must survive between requests, which in-memory storage does not; D1 is SQLite run by Cloudflare, with the schema kept in `migrations/`. Locally, Wrangler runs the same database as a SQLite file. |
| React + TypeScript, built with Vite | The challenge's "Typescript, React or similar". The page imports the engine's own types (`src/engine/types.ts`), so the page and the API cannot drift apart on field names. |
| Mock JSON directory | The challenge's "Store mock data in JSON". 61 invented clinicians in `data/clinicians.json`; the rules and weights in `data/settings.json`, so they change without touching code. |
| Vitest | Runs the engine tests in Node with a fixed clock. |

## Data sources

The challenge asks that the engine "integrate with real-time data sources (e.g., data lake)". In this prototype there is no data lake to connect to, so the integration is a seam, and the rest is design.

The seam is `src/server/data.ts`. Everything else reads the clinician directory and the settings through it, and the engine takes them as plain arguments. Replacing the JSON files with a live source changes that one module, not the engine or the routes.

How a real-time source would plug in (design only, not built):

- Clinician profiles (licenses, insurers, languages, specialties, roles, accepting new patients) change slowly. A scheduled export from the data lake writes a snapshot, for example every 15 minutes, into a table or key-value store next to the API; `data.ts` reads the snapshot, so a match never waits on the data lake and keeps working if the lake is down.
- Availability changes by the minute. It would come from the scheduling system (the EHR's calendar) through the `SchedulingProvider` interface in `src/server/scheduling.ts`, which today is the mock. The engine needs only "minutes until the next free opening" per clinician, which the real scheduler can answer directly; the mock's "one average gap per booking" estimate would no longer be needed.
- Load would come from the scheduler's booked sessions instead of the mock's `booked_hours_this_week` plus the `assignments` table.
- The audit log (`match_log`) flows the other way: exported to the data lake, joined with outcomes (first appointment kept, re-match requested), it is the material for tuning the weights (see [roadmap.md](roadmap.md)).
- The settings would move into a versioned table with an approval step, so a weight change is reviewed and every audit row keeps pointing at the `rules_version` it was scored with.

## Scalability

- States: a new state is one entry in the settings (`states`, with its time zone) and the licenses on its clinicians. The engine has no state-specific code; the license rule reads each clinician's `licensed_states`, and other spellings of a state ("District of Columbia") are entries in `state_aliases`.
- Providers: a match filters the directory, then scores each remaining clinician once, so the work grows in step with the number of clinicians. At 61 this is instant. At tens of thousands, the snapshot would be indexed by state, so each match only reads that state's clinicians; with the database bound, the functions keep nothing in memory between requests, so more requests run as more instances.
- Algorithm complexity: the weights are a table per appointment type and urgency, and a new scored part (such as the clinical match score in the roadmap) is one more column and one more line in the formula. Because the engine is pure and each audit row carries its `rules_version`, a new version can be run beside the old one on the same requests and compared before it goes live.

## Privacy and security

- The intake has no field for a name, contact detail, date of birth or free-text note. Validation keeps only the known fields, so anything else in a request is dropped before matching and before logging.
- `language` must be one of a fixed list (the directory's languages plus common languages spoken in the US, in `data/settings.json`, shown by GET /meta); anything else is refused with a 400, so no name or note can enter through it. `insurance_provider` is a short name with letters (up to 60 characters); an insurer outside the directory still works for matching (it counts as out of network), but the audit log stores it as "other": the log only ever holds the directory's own names. A refused request is logged with the name of the field that failed, never the value that was sent.
- GET /clinicians shows the directory without caseloads: weekly capacity, booked hours and the raw scheduling offset are internal and appear only in the care-team view.
- The audit log is readable only with the reviewer key. Without a key configured on the server, nobody can read it.
- /match/explain builds its sentence from fixed templates, not from an AI model, so no patient detail leaves the system; its POST form keeps the answers out of the web address.
- The score breakdown is returned only in the care-team view; the patient sees the score and the plain reasons.
- Every API route answers JSON, for any method and even when something unexpected breaks (a method a route does not take answers 405), so no error page leaks internals. A path that is neither the page nor an API route answers 404.

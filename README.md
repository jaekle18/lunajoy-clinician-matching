# Smart Clinician Matching Engine

A working prototype of a clinician matching service, built for LunaJoy's technical challenge. The 61 clinicians are invented; the weights and rules live in one settings file.

## At a glance

- **What it does:** a patient answers the eight questions from the brief and gets a ranked list of clinicians, each with a score out of 100 and plain reasons, including what the clinician lacks.
- **Rules that never bend:** licensed in the patient's state; the right kind of clinician (prescribers for medication); taking new patients; not paused by the care team.
- **How it ranks:** availability and insurance weigh most, as the brief's "High Priority"; load, clinical needs and time slots count too, with weights that change with urgency. A language or gender wish nobody can meet is dropped openly, and each card that misses it loses a share of its score.
- **The weights:** out of 100 points, availability 30 to 50, insurance 25 for therapy or 30 for medication, load 15, clinical needs up to 20 (therapy only), time slots 5 to 15; an immediate request moves 10 points to availability. The four weight tables are in [matching logic](docs/matching-logic.md).
- **Load balancing:** each booking uses up the clinician's next opening and fills their week, so the next patients go to clinicians with room.
- **Audit:** every match, and every booking with the match it came from, is logged without names; the care team sees the points behind each score with a reviewer key.
- **How success is measured:** time to first appointment, in-network match rate, clinician load spread, re-match rate and first-session no-show rate, weekly per state and appointment type; the weights would be tuned from them, one change at a time ([roadmap](docs/roadmap.md)).
- **Try it:** the [live demo](https://lunajoy-clinician-matching.pages.dev) has four one-click example patients for reviewers, in a strip under the banner, outside the patient's form; the API answers POST /match, GET /clinicians and GET or POST /match/explain.
- **Built with:** React and TypeScript, an API on Cloudflare Pages Functions, a SQLite database (Cloudflare D1), and tests that check the worked examples and thousands of random patients.
- **Read next:** [matching logic](docs/matching-logic.md) for the formula and worked examples; [architecture](docs/architecture.md); [decisions and assumptions](docs/decisions-and-assumptions.md); [roadmap](docs/roadmap.md).

Live demo: https://lunajoy-clinician-matching.pages.dev

![The patient view: intake on the left, ranked clinicians with scores and plain reasons on the right](docs/images/patient-view.jpg)

![The care-team view: the same match with the points behind each score](docs/images/care-team-view.jpg)

Five patients to try. The numbers are what the engine returns when nobody has booked recently. A booking counts toward that clinician's load and uses up one of their openings for 7 days; on the live demo for one hour only, so one visitor's booking does not change what the next one sees for a week.

1. A patient in Florida who prefers Spanish and a female clinician, has Aetna, wants therapy for anxiety and perinatal mental health, prefers mornings, and needs care soon (immediate). Ana Torres, LMHC comes first with 93, available within the hour. Laura Kim, LCSW is also listed, with 51 and "Out of network with Aetna" in her reasons.
2. A patient in Georgia who speaks English, has no gender preference, has Medicaid, wants medication management, prefers evenings, and is flexible. The clinical-needs question disappears when medication is chosen. Rachel Green, PMHNP-BC comes first with 73, James Patel, MD second with 57.
3. The first patient, living in Ohio. There is no list, only the message "No LunaJoy clinician is licensed in Ohio yet. Our care team can follow up."
4. Ten patients like the first one, each booking the first card. Searching without booking changes nothing. Ana Torres stays first for seven bookings while her score falls (93, 86, 77, 76) as her openings fill and her week gets fuller; the eighth patient gets Sofia Ramirez, LCSW (63), because Ana Torres's next opening is now more than 72 hours away. Try this one on a local run (below), where bookings count for 7 days; on the live demo they count for one hour.
5. A patient in Georgia who prefers Portuguese, has no gender preference, has Aetna, wants therapy for postpartum depression, prefers afternoons, and is flexible. Nobody licensed in Georgia speaks Portuguese, so the list shows clinicians who speak English and says so above the list; every card reads "Speaks English (you asked for Portuguese)". Rebecca Allen, LCSW comes first with 69: the dropped language takes a fifth off her 86, so the score does not claim a fit she does not have.

## The problem

Patients who wait days for a first appointment may not start care at all. A clinician outside the patient's insurance network can mean an unexpected bill. And a matcher that always favors the same profiles overloads a few clinicians while others have open hours.

## Principles

- Safety first: a state license is never relaxed. Nobody is shown a clinician who cannot legally treat them.
- Every score is explained: each result carries a one-line reason, naming what fits and what does not, and the care team can see the points behind it. A wish that had to be dropped is named on the card and costs points, so a score never claims a fit the clinician lacks.
- No clinician is overloaded: each booking uses up the clinician's next opening and adds to their week, so new patients flow to clinicians with room.
- Privacy by default: the intake has no field for a name, contact detail or note; the language comes from a fixed list and the log keeps insurers by their directory names; a refused request is logged without the value sent; clinicians' caseloads stay internal; the audit log is readable only with the reviewer key.

## How matching works

1. Validate the intake and normalize it ("fl", "FL" and "Florida" are the same state).
2. Hard rules, never relaxed: licensed in the patient's state; offers the appointment type (medication only with prescribers); taking new patients; not paused by the care team; not excluded by a re-match.
3. Wishes: gender and language are kept unless nothing fits; then the smallest relaxation that finds clinicians is used (gender alone, then language alone, then both), and the result says which. A relaxed language falls back to English speakers.
4. Score from 0 to 100 with weights that depend on appointment type and urgency: availability (the next free opening, after recent bookings), insurance, clinical needs, time slots, load; less a fifth for a dropped language or a tenth for a dropped gender on each card that misses it, which the card names.
5. Rank, explain and return the top 10.

The full formula, the weights tables, the tie-breaks and five worked examples: [docs/matching-logic.md](docs/matching-logic.md).

## API

Base URL: https://lunajoy-clinician-matching.pages.dev. Every API route answers JSON, errors included: `{"error": "...", "field": "..."}` with status 400 for a bad request, 401 for a missing reviewer key, 405 for a method the route does not take, 409 for booking a clinician who is not taking new patients, and 500 for an unexpected failure. Any other path answers 404.

POST /match returns the ranked clinicians for an intake.

```bash
curl -s https://lunajoy-clinician-matching.pages.dev/match \
  -H "content-type: application/json" \
  -d '{"state":"FL","language":"Spanish","gender_preference":"female","insurance_provider":"Aetna","appointment_type":"therapy","clinical_needs":["anxiety","perinatal"],"preferred_time_slots":["mornings"],"urgency_level":"immediate"}'
```

The first of three results (`next_available` depends on when you ask):

```json
{
  "clinician_id": "c_001",
  "full_name": "Ana Torres",
  "credential": "LMHC",
  "role": "therapist",
  "matching_score": 93,
  "explanation": "Licensed in Florida · In network with Aetna · Available within the hour · Speaks Spanish · Treats anxiety and perinatal mental health · Offers mornings",
  "availability": true,
  "next_available": "2026-11-28T15:45:00.000Z",
  "next_available_local": "Within the hour",
  "overlapping_attributes": ["state: FL", "language: Spanish", "gender: female", "insurance: Aetna", "appointment_type: therapy", "clinical_need: anxiety", "clinical_need: perinatal", "time_slot: mornings", "availability: within 72 hours"]
}
```

Sent with the reviewer key in an `x-reviewer-key` header, each result also carries `score_breakdown`: the points per part, the load ratio, the availability tier and any points taken off for a dropped wish (the care-team view).

GET /clinicians returns the clinician mock data, optionally for one state: names, credentials, licenses, insurers, languages, specialties, time slots, the next opening and a paused flag. Caseloads stay internal: with the reviewer key, each record also carries its weekly capacity, booked hours, bookings in the booking window and load ratio.

```bash
curl -s "https://lunajoy-clinician-matching.pages.dev/clinicians?state=FL"
```

GET /match/explain returns one plain-language sentence about the top match. It takes the same fields as POST /match, as query parameters; lists are comma-separated. For real patients use POST /match/explain with the same JSON body as POST /match: the answers, clinical needs included, then travel in the body and never appear in a web address, which servers and browsers keep a record of.

```bash
curl -s "https://lunajoy-clinician-matching.pages.dev/match/explain?state=FL&language=Spanish&gender_preference=female&insurance_provider=Aetna&appointment_type=therapy&clinical_needs=anxiety,perinatal&preferred_time_slots=mornings&urgency_level=immediate"

curl -s https://lunajoy-clinician-matching.pages.dev/match/explain \
  -H "content-type: application/json" \
  -d '{"state":"FL","language":"Spanish","gender_preference":"female","insurance_provider":"Aetna","appointment_type":"therapy","clinical_needs":["anxiety","perinatal"],"preferred_time_slots":["mornings"],"urgency_level":"immediate"}'
```

POST /book books the clinician's next free opening through the mock scheduler and records the booking, which counts toward that clinician's load and availability for 7 days (one hour on the live demo, which sets `BOOKING_WINDOW_HOURS=1`; GET /meta reports the window as `booking_window_hours`). With the `match_id` of the list it came from (the page sends it), the booking also appears on that match's row in the audit log, so the log shows which clinician the patient chose; an unknown `match_id` is refused.

```bash
curl -s https://lunajoy-clinician-matching.pages.dev/book \
  -H "content-type: application/json" \
  -d '{"clinician_id":"c_061","match_id":"m_3bdf68cca0bd"}'
```

POST /book/reset clears the demo's bookings so the worked examples hold again (care team only, reviewer key; the audit log, bookings included, is kept). The care-team view has a "Reset bookings" button for it.

GET /audit returns the latest match outcomes (default 20, at most 100 with `?limit=`), each with the bookings made from it. It needs the reviewer key in the `x-reviewer-key` header; the key is sent with the submission e-mail.

```bash
curl -s "https://lunajoy-clinician-matching.pages.dev/audit?limit=5" \
  -H "x-reviewer-key: $REVIEWER_KEY"
```

GET /meta returns the lists the intake form offers (states and whether each is served, languages, insurers, clinical needs, time slots), read from the data.

```bash
curl -s https://lunajoy-clinician-matching.pages.dev/meta
```

GET /health runs one fixed match (example 1, with bookings left out) and one database read; it answers 200 only when Ana Torres comes first with 93 and the database answers, otherwise 503. (A local run without a database reports `"database": "memory"`.)

```bash
curl -s https://lunajoy-clinician-matching.pages.dev/health
```

Every field, response and table: [docs/data-schema.md](docs/data-schema.md).

## Run it locally

You need Node.js 22 or later. No Cloudflare account is needed: the page, the API and a local SQLite copy of the database all run on your machine.

```bash
npm install
npm test
echo "REVIEWER_KEY=local-dev-key" > .dev.vars
npm start
```

Then open http://localhost:8788. `npm start` builds the web page, creates the local database from `migrations/`, and serves the page and the API with Wrangler (Cloudflare's local runner) on port 8788. The `.dev.vars` file gives the local server its reviewer key, so the care-team view and GET /audit work with `local-dev-key`; the file is never committed.

## Tests

The engine tests (Vitest, in `tests/`) run against the real mock data with a fixed clock (Saturday 28 November 2026, 10:00 AM Eastern), so every worked example holds at any hour. They cover:

- The worked examples: Ana Torres 93 and Laura Kim 51; Rachel Green 73 and James Patel 57; Ohio with no list; rounding half up (92.5 to 93, 56.5 to 57).
- The hard rules: every result in every served state is licensed there, for therapy and medication; medication ignores clinical needs and matches only prescribers; therapy matches only therapists and psychologists; a clinician paused by the care team is never matched; a clinician excluded by a re-match is not offered again.
- A negative control: the license check is run against a planted bug (every clinician pretends to be licensed in Florida) and must catch it, which proves the check can fail.
- The backend priorities: sooner availability ranks higher; in network ranks above out of network; insurer names match whole ("BCBS" is not "BCBS Medicaid"); immediate urgency weighs availability more than flexible; looking twice gives the same list; ten bookings spread across three near-equal clinicians.
- Bookings on the real data: ten patients like example 1 who each book their first card do not all land on one clinician, and a booking moves the clinician's next opening later and lowers their score.
- The fallbacks: no Portuguese-speaking clinician in Georgia relaxes language and says so; only what is needed is relaxed (Portuguese and female in Georgia keeps the female clinicians); a relaxed language falls back to English speakers; gender is relaxed before language; a dropped wish takes its share off every card that misses it and is named there, without changing the order or sending a score to 0, checked for every served state, language, gender, type and urgency (the "Georgia · Portuguese" example: Rebecca Allen 69, not 86); when everyone is booked beyond 7 days the list still comes, with every card marked not available.
- Privacy: a language outside the fixed list ("Jane Doe") and an insurer without letters ("555-0100") are refused; a refused request is logged with the field name only, never the value sent; an unknown insurer is never repeated back ("your insurer") and is logged as "other"; "cash" and "none" count and log as Self-pay; insurers and languages read as the directory spells them ("aetna" reads "Aetna"); D.C. is understood in its common spellings.
- Validation, time zones (an opening late on a Florida evening is "today" even when the server's UTC clock is already on the next day), the explanation sentence, and the booking window (7 days, or the hours a demo sets).
- A randomized run (`tests/fuzz.test.ts`): 3,000 random intakes across all states, languages, insurers, bookings and hours of the day; the engine never throws, and every result is licensed in the patient's state, scored 0 to 100, sorted, explained, of the right role, keeps every wish that was not named as relaxed, and names every dropped wish on the card, with its share taken off.

`npm run test:tz` runs the same tests under two time zones (UTC and America/Asuncion).

`scripts/acceptance.mjs` checks a running deployment, one check per requirement of the challenge (the page, the endpoints, the worked examples, the hard rules, the fallbacks, validation, the closed audit log):

```bash
node scripts/acceptance.mjs https://lunajoy-clinician-matching.pages.dev
REVIEWER_KEY=local-dev-key node scripts/acceptance.mjs http://localhost:8788 --allow-writes
```

With `REVIEWER_KEY` set it adds the care-team checks (the score breakdown, the audit log). `--allow-writes` adds the booking and load checks, which make real bookings and then reset them: use it on a local run only, never on the live demo.

## Project structure

```
data/clinicians.json        61 invented clinicians (the mock directory)
data/settings.json          weights, availability tiers, relax order, the share taken off for a dropped wish, overrides, served states and time zones
docs/                       architecture, matching logic, data schema, decisions and assumptions, roadmap
functions/                  one file per API route (Cloudflare Pages Functions)
migrations/0001_audit.sql   match_log (audit of every match) and assignments (bookings that feed load)
migrations/0002_booking_log.sql  booking_log (audit of every booking and the match it came from)
scripts/acceptance.mjs      checks a running deployment against the challenge's requirements
src/engine/                 the matching engine: types, rules and scoring, time zones (no I/O)
src/server/                 the data source, HTTP helpers, one match end to end, the store, the mock scheduler
tests/                      the engine tests and a randomized run
web/                        the React + TypeScript front end (Vite)
vite.config.ts              builds web/ into dist/
vitest.config.ts            runs the tests in tests/
wrangler.toml               the Cloudflare Pages project and its D1 database
```

## Documentation

- [Architecture](docs/architecture.md): components, data flow, tech stack, data sources, scalability, privacy.
- [Matching logic](docs/matching-logic.md): order of operations, scoring formula, weights, tie-breaks, worked examples, reasoning.
- [Data schema](docs/data-schema.md): patient intake, clinician record, responses, database tables, settings.
- [Decisions and assumptions](docs/decisions-and-assumptions.md): where the challenge left room, and what was chosen.
- [Roadmap](docs/roadmap.md): the switching flow, a deeper clinical match score, real-time data, outcome metrics.

## Notes

This is a hiring-challenge prototype with invented clinicians; it is not a LunaJoy service.

Built with the help of Claude Code, an AI coding tool; the product decisions are mine.

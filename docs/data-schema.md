# Data schema

The types live in `src/engine/types.ts` and are shared by the engine, the API and the web page. Field names follow the challenge: `state`, `language`, `gender_preference`, `insurance_provider`, `appointment_type`, `clinical_needs`, `preferred_time_slots`, `urgency_level`.

## Patient intake (POST /match body)

| Field | Type | Required | Accepted values |
|---|---|---|---|
| `state` | string | yes | two-letter code or full name, any case ("FL", "fl", "Florida"); "DC", "Washington DC" and "District of Columbia" all mean DC |
| `language` | string | yes | one of the supported languages (`supported_languages` in the settings, listed by GET /meta: the directory's languages plus common languages spoken in the US), any case; anything else answers 400 |
| `gender_preference` | string | no (default `no_preference`) | `female`, `male`, `non_binary`, `no_preference` (also "woman", "man", "nonbinary", "any", "none") |
| `insurance_provider` | string | yes | an insurer name with letters, compared whole and ignoring case; `Self-pay` (or "none", "cash") when the patient pays; an insurer the directory does not know counts as out of network, is shown as "your insurer" (never repeated back) with a coverage note, and is logged as "other" |
| `appointment_type` | string | yes | `therapy` or `medication` |
| `clinical_needs` | list of strings | no | keys or labels from the settings: `anxiety`, `depression`, `trauma`, `perinatal`, `postpartum`, `infertility`, `birth_trauma`, `grief`, `menopause`, `life_transitions`, `ocd`, `adhd`, `couples`. Unknown ones are dropped with a note. Ignored, with a note, for medication. |
| `preferred_time_slots` | list of strings | no | `mornings`, `afternoons`, `evenings`, `weekends`; an unknown slot is a 400 error |
| `urgency_level` | string | no (default `flexible`) | `immediate` or `flexible` |
| `exclude_clinician_ids` | list of strings | no | clinician ids not to offer again (re-matching), written like `c_001` (case and spaces do not matter); anything not written like a clinician id is refused (400), never ignored |

Nothing else is read: a field such as a name or an e-mail address sent with the intake is dropped before matching and is never logged.

## Clinician record (data/clinicians.json, GET /clinicians)

| Field | Type | Meaning |
|---|---|---|
| `id` | string | `c_001` to `c_061` |
| `full_name` | string | invented name |
| `credential` | string | LMHC, LCSW, LMFT, LPC, PsyD, MD, DO, PMHNP-BC, PA-C |
| `role` | string | `therapist`, `psychologist`, `psychiatrist`, `psychiatric_nurse_practitioner`, `physician_assistant` |
| `gender` | string | `female`, `male`, `non_binary` |
| `languages` | list | spoken languages, e.g. `["English", "Spanish"]` |
| `licensed_states` | list | two-letter codes |
| `insurance_accepted` | list | insurer names |
| `specialties` | list | clinical-need keys from the settings |
| `time_slots` | list | `mornings`, `afternoons`, `evenings`, `weekends` |
| `next_opening_offset_minutes` | number | mock scheduling: minutes from the request to the next open slot, before bookings |
| `weekly_capacity_hours` | number | hours the clinician sees patients in a week |
| `booked_hours_this_week` | number | hours already booked (the session load) |
| `accepting_new_patients` | boolean | false means never matched |
| `trauma_informed` | boolean | future clinical match score; not scored in v1 |
| `lgbtq_affirming` | boolean | future clinical match score; not scored in v1 |

GET /clinicians answers `{"count": 61, "clinicians": [...]}` (`?state=FL` keeps the clinicians licensed there). The public view leaves out the caseload fields (`weekly_capacity_hours`, `booked_hours_this_week`, `next_opening_offset_minutes`) and adds `paused` and `next_available` (ISO 8601, after recent bookings). With the reviewer key every field is returned, plus `paused_clinician_ids`, plus `booking_window_hours`, and each record gains `assigned_in_window` (bookings inside the window) and `load_ratio`.

## Match response (POST /match)

| Field | Type | Meaning |
|---|---|---|
| `match_id` | string | the audit row's id |
| `rules_version` | string | e.g. `weights-v3` |
| `status` | string | `ok` or `no_match` |
| `state` | string | the normalized two-letter code |
| `message` | string | only when `no_match`: the care-team message |
| `relaxed` | list | wishes relaxed, each `{"wish": "gender_preference" or "language", "message": "..."}` |
| `notes` | list | e.g. that clinical needs are not used for medication |
| `results` | list | the ranked clinicians, at most 10 |

Each result:

| Field | Type | Meaning |
|---|---|---|
| `clinician_id`, `full_name`, `credential`, `role` | string | who |
| `matching_score` | integer | 0 to 100, halves rounded up |
| `explanation` | string | plain reasons joined by " · " |
| `availability` | boolean | true when the next free opening is within 72 hours |
| `next_available` | string | the opening, ISO 8601 in UTC |
| `next_available_local` | string | "Within the hour", "Today", "Tomorrow" or e.g. "Mon, Nov 30", in the patient's state time zone |
| `overlapping_attributes` | list | e.g. `"insurance: Aetna"`, `"clinical_need: perinatal"` |
| `score_breakdown` | object | care-team view only: `availability`, `insurance`, `clinical_needs`, `time_slots`, `load` (points, to the cent; with `wish_penalty` they add up to the score), `load_ratio`, `availability_tier`, `wish_penalty` (points taken off for relaxed wishes the clinician misses, 0 when none), `wishes_not_met` (each `{"wish", "share", "points"}`) |

Example 1 in the care-team view, with the clock fixed at Saturday 28 November 2026, 10:00 AM Eastern (the real response holds three results; the first is shown):

```json
{
  "match_id": "m_3bdf68cca0bd",
  "rules_version": "weights-v3",
  "state": "FL",
  "notes": [],
  "status": "ok",
  "relaxed": [],
  "results": [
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
      "overlapping_attributes": ["state: FL", "language: Spanish", "gender: female", "insurance: Aetna", "appointment_type: therapy", "clinical_need: anxiety", "clinical_need: perinatal", "time_slot: mornings", "availability: within 72 hours"],
      "score_breakdown": {"availability": 40, "insurance": 25, "clinical_needs": 15, "time_slots": 5, "load": 7.5, "load_ratio": 0.5, "availability_tier": "real-time (within 1 hour)", "wish_penalty": 0, "wishes_not_met": []}
    }
  ]
}
```

A request that fails validation answers 400 with `{"error": "state is required", "field": "state"}`; a body that is not JSON answers 400 with `{"error": "request body must be valid JSON", "field": "body"}`.

## Other responses

- GET /match/explain (the fields as query parameters) and POST /match/explain (the same JSON body as POST /match, which keeps the answers out of the web address): `{"match_id", "status", "explanation", "top_match": {"clinician_id", "full_name", "credential", "matching_score"}}`. For example 1 the explanation reads: "Ana Torres, LMHC is your best match (score 93 of 100): licensed in Florida, in network with Aetna, available within the hour, speaks Spanish, treats anxiety and perinatal mental health and offers mornings."
- POST /book, body `{"clinician_id": "c_061", "match_id": "m_3bdf68cca0bd"}` (`match_id` optional; when sent it must be a logged match, otherwise 400): `{"booked": true, "clinician_id": "c_061", "slot": "2026-11-29T02:00:00.000Z", "mock": true, "full_name": "Alicia Nguyen", "credential": "LMHC", "match_id": "m_3bdf68cca0bd"}` (the slot shown is for the fixed clock). An unknown id answers 400; a paused clinician or one not taking new patients answers 409.
- POST /book/reset (reviewer key): clears the demo's bookings so the worked examples hold again; the audit log is kept. `{"reset": true, "bookings_removed": 3}`; without the key, 401.
- GET /audit (reviewer key): `{"total", "showing", "rows": [...]}`, newest first, each row with `booked` (the bookings made from that match: `{"clinician_id", "slot", "at"}`); without the key, 401.
- GET /meta: `rules_version`; `states` (all 50 states and DC, each `{"code", "name", "served"}`); `languages` (the directory's, offered by the form); `supported_languages` (every language the API accepts); `insurers` (plus "Self-pay"); `clinical_needs` (`{"key", "label"}`); `time_slots` (`{"key", "label", "hours"}`).
- GET /health: `{"ok": true, "rules_version": "weights-v3", "fixed_match": {"top": "Ana Torres", "score": 93, "ok": true}, "database": "ok", "clinicians": 61}`, status 200; 503 when the fixed match or the database read fails.

## Database tables (D1, migrations/0001_audit.sql)

`match_log`: one row per match request, including the ones that fail validation (for those, `request_json` holds only the source and the name of the field that failed, e.g. `{"source": "match", "field": "state"}`; a body that is not JSON is `"field": "body"`).

| Column | Type | Content |
|---|---|---|
| `id` | TEXT, primary key | the `match_id` |
| `at` | TEXT | ISO 8601, UTC |
| `rules_version` | TEXT | e.g. `weights-v3`; older rows carry `weights-v1` or `weights-v2` (see "Rules versions" in matching-logic.md) |
| `status` | TEXT | `ok`, `no_match` or `invalid` |
| `request_json` | TEXT | the structured intake only, plus `source` (`match` or `explain`); the insurer by its directory name, "Self-pay" or "other"; for an invalid request, only `source` and the name of the field that failed |
| `result_json` | TEXT | the ranked clinician ids with their scores |
| `relaxed_json` | TEXT | the wishes relaxed, in order |

Index: `idx_match_log_at` on `at`.

`assignments`: one row per booking; feeds load and availability for the booking window: 7 days, or the hours a demo sets in `BOOKING_WINDOW_HOURS` (the live demo: 1).

| Column | Type | Content |
|---|---|---|
| `id` | TEXT, primary key | e.g. `a_...` |
| `clinician_id` | TEXT | the booked clinician |
| `at` | TEXT | when the booking was made, ISO 8601, UTC |
| `slot` | TEXT | the opening booked, ISO 8601 |

Index: `idx_assignments_clinician_at` on (`clinician_id`, `at`).

`booking_log` (migrations/0002_booking_log.sql): one row per booking, never cleared (the demo reset clears `assignments` only), so the audit shows which clinician each patient chose and from which match.

| Column | Type | Content |
|---|---|---|
| `id` | TEXT, primary key | e.g. `b_...` |
| `at` | TEXT | when the booking was made, ISO 8601, UTC |
| `match_id` | TEXT | the match the booking came from; null for an API booking sent without one |
| `clinician_id` | TEXT | the booked clinician |
| `slot` | TEXT | the opening booked, ISO 8601 |

Index: `idx_booking_log_match` on `match_id`.

An audit row for example 1, as GET /audit returns it:

```json
{
  "id": "m_3bdf68cca0bd",
  "at": "2026-11-28T15:00:00.000Z",
  "rules_version": "weights-v3",
  "status": "ok",
  "request": {
    "source": "match",
    "state": "FL",
    "language": "Spanish",
    "gender_preference": "female",
    "insurance_provider": "Aetna",
    "appointment_type": "therapy",
    "clinical_needs": ["anxiety", "perinatal"],
    "preferred_time_slots": ["mornings"],
    "urgency_level": "immediate",
    "exclude_clinician_ids": []
  },
  "result": [
    {"clinician_id": "c_001", "score": 93},
    {"clinician_id": "c_006", "score": 63},
    {"clinician_id": "c_002", "score": 51}
  ],
  "relaxed": []
}
```

In the database, `request`, `result` and `relaxed` are stored as JSON text in `request_json`, `result_json` and `relaxed_json`. An invalid request is stored as `"status": "invalid"` with `"request": {"source": "match", "field": "state"}`: the value that was sent is never stored.

## Settings (data/settings.json)

| Field | Content |
|---|---|
| `rules_version` | `weights-v3`, written on every audit row (older rows: `weights-v1`, `weights-v2`; see "Rules versions" in matching-logic.md) |
| `weights` | points per part, by appointment type (`therapy`, `medication`) and urgency (`flexible`, `immediate`) |
| `availability_tiers` | `within_minutes`, `points`, `label` for 60, 1,440, 4,320 and 10,080 minutes |
| `available_within_minutes` | 4,320 (72 hours): sets the `availability` flag |
| `relax_order` | `["gender_preference", "language"]` |
| `wish_penalty_share` | share of the score taken off a card for a relaxed wish the clinician misses: `language` 0.2, `gender_preference` 0.1 |
| `load` | `session_hours` 1, `assignment_window_days` 7 |
| `score_rounding` | `half_up` |
| `max_results` | 10 |
| `overrides` | `paused_clinician_ids` (`["c_060"]`) and a note |
| `roles_by_appointment_type` | therapy: therapist, psychologist; medication: psychiatrist, psychiatric nurse practitioner, physician assistant |
| `time_slots` | label and hours for each slot: mornings 8:00-12:00, afternoons 12:00-17:00, evenings 17:00-21:00, weekends Sat-Sun |
| `states` | the 13 served states (with DC), each with its name and time zone |
| `all_states` | all 50 states and DC, code to name, for validating the intake |
| `clinical_needs` | key to label, e.g. `perinatal`: "Perinatal mental health" |
| `states_source` | where the served states come from: LunaJoy's locations page, read 27 Nov 2026 |

# Matching logic

The engine lives in `src/engine/match.ts`. It is a set of pure functions: the API layer hands it the clock, the clinician directory, the settings (`data/settings.json`) and the number of bookings per clinician inside the booking window (7 days; the live demo sets one hour), and gets back a ranked, explained list. Every number below is read from that file and those settings (`rules_version` "weights-v3"; what changed since "weights-v1" is at the end).

## Order of operations

1. Validate and normalize the intake (`validateIntake`). A state is accepted as a two-letter code or a full name in any case ("fl", "FL", "Florida"). Unknown clinical needs are dropped with a note; an unknown time slot, appointment type or urgency is a 400 error naming the field, and so is a language outside the fixed list (GET /meta shows it) or an insurer that is not a short name with letters. A state also matches without its punctuation ("Washington D.C", "D.C."). For a medication appointment, clinical needs are ignored, with the note "Clinical needs are not used for medication appointments; the prescriber reviews them at the first visit."
2. Apply the hard rules, which are never relaxed (below).
3. Apply the patient's wishes, gender and language, relaxing them in a fixed order only when nothing fits.
4. Score every remaining clinician from 0 to 100, taking a share off for a wish that had to be relaxed and the clinician misses.
5. Rank, explain, and return the top 10 (`max_results`).

## Hard rules (never relaxed)

| Rule | Check | When nobody passes |
|---|---|---|
| State license | the clinician's `licensed_states` contains the patient's state | "No LunaJoy clinician is licensed in {state} yet. Our care team can follow up." |
| Appointment type | the clinician's role is allowed for the type: therapy = therapist, psychologist; medication = psychiatrist, psychiatric nurse practitioner, physician assistant | "No clinician licensed in {state} is taking new {therapy / medication management} patients right now. Our care team can follow up." |
| Taking new patients | `accepting_new_patients` is true | same message as above |
| Not paused by the care team | the clinician's id is not in `overrides.paused_clinician_ids` | same message as above |
| Not excluded by a re-match | the clinician's id is not in the request's `exclude_clinician_ids` | same message as above |

The license check runs first and on its own, so a state with no licensed clinician gets the first message. In both cases the response has `status: "no_match"` and no list.

## Wishes and the relax order

Gender (when the patient states a preference) and language are filters, not scores: a clinician who does not match them is left out. When nobody passes both, the engine tries the smallest relaxation first, following `relax_order`: gender alone, then language alone, then both. It stops at the first try that finds clinicians, and every relaxed wish is named in the response's `relaxed` list:

- Gender: "No {female / male / non-binary} clinician who speaks {language} fits this request in {state}: showing clinicians of any gender." (without "who speaks {language}" when language was relaxed too)
- Language: "No {language}-speaking clinician is licensed in {state}: showing clinicians who speak English. Our care team can follow up." When some are licensed there but none can take this request (a therapist who speaks it, for a medication request), the line says so instead: "No {language}-speaking clinician in {state} is taking new {therapy / medication management} patients right now: showing clinicians who speak English. Our care team can follow up."

A relaxed language falls back to clinicians who speak English, as the message says. Example: Georgia, Portuguese, female. Nobody in Georgia speaks Portuguese, so relaxing gender alone finds nobody; relaxing language alone finds female clinicians who speak English, so the female wish is kept and only the language is named as relaxed.

A relaxed wish is not free. Every clinician shown after a relaxation misses that wish, so each card loses a share of its score for it (`wish_penalty_share`: a fifth for a language, a tenth for a gender; see the score below) and says so in its reasons: "Speaks English (you asked for Portuguese)", "Male clinician (you asked for female)". Everyone shown misses the wish alike, so the order does not change; the score just stops claiming a fit the clinician does not have.

## The score

For each clinician that passed the hard rules and the wishes:

```
base  = W_availability × tier_points
      + W_insurance    × insurance_match
      + W_needs        × needs_share
      + W_slots        × slots_share
      + W_load         × (1 − load_ratio)
score = base × (1 − wish_share)
```

The weights W depend on the appointment type and the urgency, and each set adds up to 100:

| Appointment type | Urgency | Availability | Insurance | Clinical needs | Time slots | Load |
|---|---|---|---|---|---|---|
| Therapy | Flexible | 30 | 25 | 20 | 10 | 15 |
| Therapy | Immediate | 40 | 25 | 15 | 5 | 15 |
| Medication | Flexible | 40 | 30 | 0 | 15 | 15 |
| Medication | Immediate | 50 | 30 | 0 | 5 | 15 |

### Availability: tier_points

Each clinician's next free opening, in minutes from the time of the request, falls in a tier:

| Next free opening | tier_points | Label in the care-team view |
|---|---|---|
| within 60 minutes | 1.0 | real-time (within 1 hour) |
| within 24 hours (1,440 minutes) | 0.85 | within 24 hours |
| within 72 hours (4,320 minutes) | 0.65 | within 72 hours |
| within 7 days (10,080 minutes) | 0.25 | within 7 days |
| later | 0 | more than 7 days |

The next free opening accounts for bookings. Each booking takes the clinician's next opening, and the following one comes one average gap later:

```
free_sessions    = max(1, (weekly_capacity_hours − booked_hours_this_week) / session_hours)
gap_minutes      = round(7 days in minutes / free_sessions) = round(10,080 / free_sessions)
effective_offset = next_opening_offset_minutes + bookings_in_window × gap_minutes
```

`session_hours` is 1. A clinician with 15 free hours in the week moves 672 minutes later per booking; a clinician with 8 free hours moves 1,260 minutes later. The same effective offset sets the tier, the `availability` flag, the next opening shown to the patient, and the slot a booking takes (`src/server/scheduling.ts`).

### Insurance: insurance_match

1 when the clinician's `insurance_accepted` list contains the patient's insurer, compared as a whole name, ignoring case ("BCBS" never matches "BCBS Medicaid"). Also 1 for every clinician when the patient pays for themselves ("Self-pay"; "none" and "cash" count too). Otherwise 0: the clinician stays on the list, lower down, marked "Out of network with {insurer}".

### Clinical needs: needs_share

For therapy, the share of the patient's needs the clinician treats (2 of 2 = 1, 1 of 2 = 0.5); 1 when the patient picks none. For medication it is 0, and its weight is 0.

### Time slots: slots_share

The share of the patient's preferred slots (mornings, afternoons, evenings, weekends) the clinician offers; 1 when the patient picks none.

### Load: load_ratio

```
load_ratio = (booked_hours_this_week + bookings_in_window × session_hours) / weekly_capacity_hours
```

clipped to between 0 and 1 (a clinician with no capacity counts as full). Only a booking (POST /book) counts; running a match never does. A clinician whose week is half full gets half the load points.

### Dropped wishes: wish_share

0 when no wish was relaxed. Otherwise, the sum of `wish_penalty_share` over the relaxed wishes the clinician misses: 0.2 for a language, 0.1 for a gender (0.3 when both were relaxed). A share of the score rather than fixed points, for two reasons: a weak match is never pushed down to 0, and since everyone shown misses the wish alike, the order is exactly the order without it (a test checks this for every served state, language, gender, appointment type and urgency, with and without bookings). The care-team view shows the points taken off on a line of their own, for example "Language not met −17.15 (20% of the score)".

### Rounding

Each part is rounded to the cent first, as the care-team view shows it. The score is the sum of those parts, less the points for a dropped wish (its share of that sum, to the cent), shown as a whole number with halves rounded up: 92.5 becomes 93, 56.5 becomes 57, 50.4 becomes 50. So anyone can redo the sum from the numbers on the screen and land on the score shown.

## Ranking and tie-breaks

Clinicians are sorted by:

1. the rounded score, highest first;
2. the score to the cent, highest first;
3. the score to the cent before any points off for a dropped wish, highest first;
4. the sooner next free opening;
5. the lower load ratio;
6. the clinician id, alphabetically, so the same request always gives the same order.

## What each result carries

- `matching_score`: the rounded score.
- `explanation`: plain reasons joined by " · ", in this order: "Licensed in {state}"; "In network with {insurer}", "Out of network with {insurer}" or "Self-pay"; "Available within the hour" or "Next opening {today / tomorrow / Mon, Nov 30}"; "Speaks {language}" (only for a language other than English); "Speaks English (you asked for {language})" and "{Female / Male / Non-binary} clinician (you asked for {gender})" when that wish was relaxed; "Treats {the needs matched}"; "Not a specialist in {the needs asked for and not treated}"; "Offers {the slots matched}"; "Does not offer {the slots asked for and not offered}". A card is never silent about something the patient asked for: what fits is said, and so is what does not.
- `availability`: true when the next free opening is within 72 hours (`available_within_minutes` = 4,320), the challenge's "next 24–72 hours".
- `next_available`: the opening in UTC, rounded up to the next quarter hour; `next_available_local`: "Within the hour", "Today", "Tomorrow" or a date such as "Mon, Nov 30", in the patient's state time zone.
- `overlapping_attributes`: what the patient asked for and the clinician has, for example "language: Spanish", "insurance: Aetna", "clinical_need: perinatal", "time_slot: mornings", "availability: within 72 hours".
- `score_breakdown`: the points per part, the load ratio, the availability tier label, and the points taken off for a dropped wish (`wish_penalty`, with `wishes_not_met` naming each). It is returned only in the care-team view (a request carrying the reviewer key); the patient sees the score and the reasons.

## Overrides and re-matching

- `overrides.paused_clinician_ids` in the settings: clinicians the care team has paused (leave, caseload review) are never matched and cannot be booked. In the mock data, `c_060` is paused.
- `exclude_clinician_ids` in the request: for re-matching, the clinician the patient is leaving is not offered again.
- The weights, tiers, relax order, the share taken off for a dropped wish and the thresholds all live in `data/settings.json`. Every audit row records the `rules_version`, so a change of weights can be traced in the log.

## Fallbacks

- No clinician licensed in the state: no list, a care-team message (example 3).
- Licensed clinicians exist but none can take this request (type, new patients, paused, excluded): no list, a care-team message.
- Gender or language cannot be met: relaxed in order, named above the list and on every card, and paid for in the score (example 5).
- Nobody has an opening within 7 days: the list still comes; availability scores 0 and every card says not available.

## Worked examples

The tests in `tests/engine.test.ts` check these with a fixed clock: Saturday 28 November 2026, 10:00 AM Eastern. The scores do not depend on the hour, because openings are measured from the moment of the request; only the displayed days do.

### Example 1: Florida, therapy, immediate

Florida, Spanish, female clinician, Aetna, therapy, anxiety and perinatal, mornings, immediate. Weights: therapy, immediate (40, 25, 15, 5, 15).

| Clinician | Availability | Insurance | Needs | Slots | Load | Total | Shown |
|---|---|---|---|---|---|---|---|
| Ana Torres, LMHC: opening in 45 minutes, Aetna, both needs, mornings, week 15 of 30 hours | 40 × 1.0 = 40 | 25 | 15 × 2/2 = 15 | 5 | 15 × 0.5 = 7.5 | 92.5 | 93, first |
| Sofia Ramirez, LCSW: opening in 30 hours, Aetna, anxiety only, no mornings, week 20 of 28 hours | 40 × 0.65 = 26 | 25 | 7.5 | 0 | 4.29 | 62.79 | 63, second |
| Laura Kim, LCSW: opening in 48 hours, not Aetna, anxiety only, mornings, week 5 of 25 hours | 40 × 0.65 = 26 | 0 | 7.5 | 5 | 15 × 0.8 = 12 | 50.5 | 51, third |

Laura Kim stays on the list with "Out of network with Aetna" in her reasons.

### Example 2: Georgia, medication, flexible

Georgia, English, no gender preference, Medicaid, medication, evenings, flexible. Clinical needs are not asked. Weights: medication, flexible (40, 30, 0, 15, 15).

| Clinician | Availability | Insurance | Slots | Load | Total | Shown |
|---|---|---|---|---|---|---|
| Rachel Green, PMHNP-BC: opening in 20 hours, Medicaid, no evenings, week 12 of 30 hours | 40 × 0.85 = 34 | 30 | 0 | 15 × 0.6 = 9 | 73 | 73, first |
| James Patel, MD: opening in 5 days, Medicaid, evenings, week 18 of 20 hours | 40 × 0.25 = 10 | 30 | 15 | 15 × 0.1 = 1.5 | 56.5 | 57, second |

The nurse practitioner who can see the patient tomorrow outranks the psychiatrist who offers evenings but is 90% booked and five days out.

### Example 3: Ohio

No clinician in the data is licensed in Ohio. The response has `status: "no_match"`, no list, and the message "No LunaJoy clinician is licensed in Ohio yet. Our care team can follow up." The state rule is not relaxed.

### Example 4: load balancing

Only a booking (POST /book) counts toward load; running a match writes the audit log but never changes the bookings, so looking never changes rankings. Ten patients like example 1 arrive one after another, and each books the first card:

| Patient | First card | Why |
|---|---|---|
| 1 | Ana Torres 93 | opening within the hour |
| 2, 3 | Ana Torres 86 | after 1 and 2 bookings her next free opening is 717 and 1,389 minutes out: the 24-hour tier (34 points) |
| 4, 5 | Ana Torres 77 | after 3 and 4 bookings: the 72-hour tier (26 points), and her week is fuller |
| 6, 7 | Ana Torres 76 | after 5 and 6 bookings: still within 72 hours (4,077 minutes after 6) |
| 8 | Sofia Ramirez 63 | after 7 bookings Ana Torres's next opening is 4,749 minutes out, past 72 hours: she drops to 59 |
| 9, 10 | Sofia Ramirez 62 | Sofia Ramirez's own bookings now move her openings and fill her week |

Ana Torres takes seven patients while she can see them within 72 hours; then the patients go to the next clinician who can. A separate test does the same with three identical clinicians: ten bookings split 4, 3 and 3.

### Example 5: a dropped wish

Georgia, Portuguese, no gender preference, Aetna, therapy, postpartum depression, afternoons, flexible (the page's "Georgia · Portuguese" button). Nobody licensed in Georgia speaks Portuguese, so the language is relaxed and the list shows clinicians who speak English. Weights: therapy, flexible (30, 25, 20, 10, 15); a dropped language takes a fifth off (× 0.8).

| Clinician | Availability | Insurance | Needs | Slots | Load | Base | × 0.8 | Shown |
|---|---|---|---|---|---|---|---|---|
| Rebecca Allen, LCSW: opening in 52 hours, Aetna, postpartum, afternoons, week 8 of 32 hours | 30 × 0.65 = 19.5 | 25 | 20 | 10 | 15 × 0.75 = 11.25 | 85.75 | 68.6 | 69, first |
| Nicole Scott, LPC: opening in 45 minutes, not Aetna, postpartum, afternoons, week 15 of 28 hours | 30 × 1.0 = 30 | 0 | 20 | 10 | 6.96 | 66.96 | 53.57 | 54, second |

Without the share Rebecca Allen would show 86, a near-perfect score for a clinician the patient cannot talk to in her own language. Her card reads "Speaks English (you asked for Portuguese)", and the line above the list says why the list shows English speakers. The order is the same with or without the share.

## Why these priorities

The challenge's "Backend Prioritization Logic (Not Visible to Patient)" names the order, and the weights follow it:

- "Immediate Availability (High Priority)": availability carries the largest weight in every table (30 to 50). The tiers follow the sheet's two lines, "Prioritize providers with open availability in the next 24–72 hours" and "Bonus: surface clinicians with real-time availability (e.g., within 1 hour)": within the hour earns full points, and the `availability` flag is true up to 72 hours. Immediate urgency moves 10 more points to availability.
- "Insurance Constraint Optimization (High Priority)": insurance is the second-largest weight (25 for therapy, 30 for medication). It is a score, not a filter: out-of-network clinicians still appear, lower down and marked, because a patient may choose to pay for themselves.
- "Load Balancing Across Clinicians (Medium Priority)": load carries 15 points in every table. That is enough to separate near-equal clinicians, and less than the gap between an opening within the hour and one more than 72 hours away (at least 22.5 points in every table). Because each booking also uses up an opening, a clinician who keeps winning loses availability points too, and new patients move on.
- Clinical needs are scored for therapy (15 to 20 points) rather than filtered, so a patient with three needs still sees clinicians who treat two of them. The sheet's "Clinical Match Score (Optional / Future)" (trauma-informed, LGBTQ+ affirming) is designed in [roadmap.md](roadmap.md), not scored.
- Medication drops clinical needs entirely, following the sheet's disclaimer that for "medication" the clinical needs "should not be visible". In the flexible table their 20 points move to availability (+10), insurance (+5) and time slots (+5); in the immediate table their 15 points move to availability (+10) and insurance (+5).
- Time slots are a smaller weight (5 to 15): a near miss on time is better than no clinician, and immediate urgency lowers it to 5 so that "soonest" wins over "preferred hour".
- A relaxed wish takes a share off the score (a fifth for a language, a tenth for a gender). The sheet lists language and gender among the filters "Visible to Patient", and its "Engine Requirements" ask for fallbacks; a fallback list should still be honest about the fit. Language costs more for the reason it is relaxed last: a patient can work with a clinician of another gender, but not with one they cannot talk to. A share rather than fixed points, so that a weak match is never pushed down to 0 and the order of the list never changes.

## Rules versions

Every audit row carries the `rules_version` its scores came from.

- `weights-v1` (27 November 2026): the first rules.
- `weights-v2` (27 November 2026, under an hour): the first way of scoring a relaxed wish. It took fixed points off (20 for a language, 10 for a gender, never below 0) and, later that hour, a share instead. Replaced the same evening, because fixed points pushed weak matches down to 0 and swapped their places, and because one name then covered two rules: `weights-v2` rows should not be compared with each other.
- `weights-v3` (27 November 2026): a relaxed wish takes a share off the score instead (a fifth for a language, a tenth for a gender), so no card drops to 0 and the order is the order without it. Every score is the sum of its parts as the care-team view shows them, to the cent, so the screen always adds up. The language line says why when speakers are licensed but cannot take the request. Examples 1 to 4 keep their scores; a score right at a rounding boundary can move by one point.

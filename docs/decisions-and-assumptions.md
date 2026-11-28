# Decisions and assumptions

Where the challenge leaves room, this is what the prototype assumes, and why. Quotes are the challenge sheet's own words.

## Who counts as available

The sheet asks for "Availability (true/false)" on each result and to "Prioritize providers with open availability in the next 24–72 hours."

- Decision: `availability` is true when the clinician's next free opening is within 72 hours (`available_within_minutes` = 4,320). Openings sooner than that also score higher: within the hour earns full availability points (the sheet's "Bonus: surface clinicians with real-time availability (e.g., within 1 hour)"), within 24 hours 0.85, within 72 hours 0.65, within 7 days 0.25.
- A booking takes the clinician's next opening, so their next free opening moves later by one average gap (a week divided by their free sessions). A clinician who keeps being booked stops being "available" once their next free opening is past 72 hours.

## Gender and language: kept unless nothing fits

The sheet lists language and gender as filters the patient can set ("Gender (optional) – If the patient specifies a preference").

- Decision: both are filters, not scores. A clinician who does not speak the patient's language, or is not of the requested gender, is left out.
- When nothing fits, the engine uses the smallest relaxation that finds clinicians, in this order: gender alone, then language alone, then both. It names each relaxed wish on the result ("No Portuguese-speaking clinician is licensed in Georgia: showing clinicians who speak English. Our care team can follow up."). A patient in Georgia who asks for a female clinician who speaks Portuguese keeps the female clinicians; only the language is relaxed.
- A relaxed language falls back to clinicians who speak English, which is what the message says.
- A relaxed wish costs part of the score: every card that misses it loses a fifth for a language or a tenth for a gender, and its reasons say so ("Speaks English (you asked for Portuguese)"). A share rather than fixed points: the order never changes, since everyone shown misses the wish alike, and a weak match never drops to 0. Without this, a clinician who does not speak the patient's language showed 86 of 100; now 69.
- Why gender first: a patient can work with a clinician of another gender in their own language, but cannot work with a clinician they cannot talk to.

## Time slots and insurance are scored, never filters

- Time slots: the share of the patient's preferred slots the clinician offers earns points. A clinician without the preferred slot still appears, lower down, because a near miss on time beats no clinician.
- Insurance: in network earns the insurance points; out of network earns none, and the reasons say "Out of network with {insurer}". Out-of-network clinicians still appear because a patient may choose to pay for themselves. A self-pay patient gets the insurance points with every clinician.
- Insurer names are compared whole, ignoring case: "BCBS" never matches "BCBS Medicaid".
- An insurer the directory does not know still gets a list, every clinician out of network, with the reason "Out of network with your insurer" and a note that the care team can check coverage. The name typed is never repeated back or logged ("other").

## Medication: needs ignored, prescribers only

The sheet's disclaimer: "If the user selects “medication” then the clinical needs should not be visible."

- Decision: for medication, the page hides the clinical-needs question; if an API client sends needs anyway, the engine ignores them and says so in `notes` ("Clinical needs are not used for medication appointments; the prescriber reviews them at the first visit."). The clinical-needs weight is 0 for medication.
- Medication is matched only to prescribers: psychiatrists, psychiatric nurse practitioners and physician assistants. Therapy is matched to therapists and psychologists. This is a hard rule, never relaxed.

## What the patient sees, and what only the care team sees

The sheet separates "Filtering Criteria (Visible to Patient)" from "Backend Prioritization Logic (Not Visible to Patient)".

- The patient sees the score, the plain reasons, the availability flag and the overlapping attributes, which the sheet lists as the output of each match.
- The score breakdown (points per part, the load ratio, the availability tier, the points off for a relaxed wish) is returned only in the care-team view, with the reviewer key.

## Mock availability is relative to the request time

Each mock clinician carries `next_opening_offset_minutes`: the minutes from "now" to their next open slot. The opening shown is "now" plus that offset (plus any bookings), rounded up to the next quarter hour. This keeps the demo meaningful at any hour of any day; the tests fix the clock so the worked examples always produce the same days and scores.

Openings are shown as a day ("Within the hour", "Today", "Tomorrow", "Mon, Nov 30") in the patient's state time zone, not as a clock time, because the mock offsets can land at hours no clinician works (an opening 20 hours after a 10:00 AM request falls at 6:00 AM). The server runs on UTC; every day shown is computed in the patient's state time zone.

## Served states, insurers and specialties

- The served states follow LunaJoy's public locations page (https://www.hellolunajoy.com/locations), read 27 Nov 2026: "We currently serve the following states: Alaska, California, Florida, Georgia, Illinois, Pennsylvania, Maryland, New Jersey, New York, North Carolina, Texas, Washington D.C, Virginia". Every mock clinician is licensed only in these 13.
- The insurers and specialties are modeled on LunaJoy's public website.
- The clinicians are invented: 61 records with invented names, licenses, insurers, languages, specialties, openings and caseloads.

## The explanation uses templates, not an AI model

The sheet's bonus asks for a "natural-language explanation of the top match" (GET /match/explain). The sentence is built from fixed templates over the same reasons the patient sees, so no patient detail is sent to an outside model, and the same request always gives the same sentence. GET puts the answers in the web address, where servers and browsers keep a record of them, so the same endpoint also takes POST with a JSON body; that is the one for real patients.

## The audit log needs a reviewer key

The sheet: "Log all match outcomes for auditing and compliance." Every booking is logged with the match it came from, so the log shows which clinician each patient chose. Every match request is logged, including the ones with no match and the ones that fail validation (a body that is not JSON at all included), with the rules version that scored it. The log holds the structured intake only: the language from a fixed list, the insurer by its directory name or "other", and for a refused request only the name of the field that failed, never the value sent. So no name or contact detail can reach it, and GET /audit answers only with the reviewer key (sent with the submission e-mail); without it, 401.

## Load: only a booking counts

The sheet asks to "Distribute matches evenly using a "match count" or session load score." The prototype uses both: the session load score (`booked_hours_this_week` over `weekly_capacity_hours`) plus a count of patients booked inside the booking window (7 days; one hour on the live demo). A match that is only looked at does not count, because a patient comparing options, or a reviewer testing the demo, would otherwise push clinicians down without anyone being booked. Bookings older than 7 days stop counting. The live demo shortens this to one hour (`BOOKING_WINDOW_HOURS=1`): several reviewers share it, and one reviewer's booking should not change the numbers the next one sees for a week. A local run keeps the 7 days, so example 4 can be tried there.

## Overrides

The sheet: "Must support prioritization weights, override rules, and fallbacks."

- Weights: `data/settings.json`, one table per appointment type and urgency.
- Override rules: the care team can pause a clinician (`overrides.paused_clinician_ids`), who is then never matched and cannot be booked; a re-match can exclude the clinician the patient is leaving (`exclude_clinician_ids`).
- Fallbacks: relaxed wishes, named and paid for in the score; a care-team message when no clinician can be offered.

## Hosting

The sheet's examples are "Render, Vercel, Railway"; this runs on Cloudflare Pages, with the API as Pages Functions in TypeScript (the sheet allows "Node.js, or similar") and the data in JSON plus D1, which is SQLite.

## Out of scope in v1

- The controlled switching flow ("Optional/Future" in the sheet) and the deeper clinical match score ("Optional / Future") are designed in [roadmap.md](roadmap.md), not built.
- There is no live data lake to connect to; the integration point is described in [architecture.md](architecture.md#data-sources).
- Bookings are mock: POST /book records the assignment and returns the slot; no calendar is changed.

# Roadmap

Designs for the challenge's optional and future items. None of this is built in v1.

## 1. Controlled switching flow

The sheet's "Switching Clinicians – Controlled Flow (Optional/Future)" asks to "Require post-session feedback before switching", "Encourage a second session if feedback is unclear", "Allow switching only after consistent dissatisfaction" and "Optionally alert Care Navigation team for manual follow-up."

States of a patient-clinician pair:

| State | Enters when | Patient sees | Leaves to |
|---|---|---|---|
| Matched | a booking is made | the clinician and the first appointment | In care, after the first session |
| In care | a session has taken place | a short feedback form after each session (fit: good, unsure, poor; one optional reason from a fixed list, no free text) | Unsure or Dissatisfied, on feedback |
| Unsure | feedback is "unsure", or mixed | a suggestion to keep the next session before deciding | In care (next feedback good), Dissatisfied (next feedback poor) |
| Dissatisfied | two consecutive "poor" feedbacks, or "poor" after "unsure" | the option to switch | Re-matching |
| Re-matching | the patient chooses to switch | a new ranked list without the current clinician | Matched |

- A switch request before any feedback opens the feedback form first; there is no switch button without it.
- Re-matching is the same POST /match with `exclude_clinician_ids` holding the clinician being left, which v1 already supports.
- Care Navigation is alerted (a task in their queue) when a pair reaches Dissatisfied, when a patient re-matches a second time, or when a feedback reason is a safety one; a navigator can then call the patient before the switch.
- The rule for "consistent" (two poor in a row) is a setting, like the weights, and every transition is written to the audit log.

## 2. Deeper clinical match score

The sheet's "Clinical Match Score (Optional / Future)": "Future matching logic may consider deeper compatibility (e.g., trauma-informed, LGBTQ+ affirming)."

- The data already carries both flags on every clinician (`trauma_informed`, `lgbtq_affirming`); v1 does not score them.
- Design: the intake gains optional yes/no questions ("I would like a clinician who is LGBTQ+ affirming", "trauma-informed care matters to me"). Each answered question becomes one more scored part, the share of the patient's compatibility wishes the clinician meets, with its own weight in each table, taken from the clinical-needs and time-slot weights so that availability and insurance keep their lead.
- It stays a score, not a filter, and the reasons say "LGBTQ+ affirming" when it matches. A patient who answers nothing gets the same ranking as today.
- Later inputs: clinician-reported modalities (for example CBT or EMDR), outcomes by need (which clinicians' patients improve on a measure such as the PHQ-9), and the patient's earlier feedback.

## 3. Real-time data and scheduling

- Clinician profiles from the data lake as a frequently refreshed snapshot read through `src/server/data.ts`, so a match never waits on the lake and survives its downtime (see [architecture.md](architecture.md#data-sources)).
- Live availability from the scheduling system through the `SchedulingProvider` interface (`src/server/scheduling.ts`): the real next free opening per clinician replaces the mock offset and its booking estimate, and POST /book holds a real slot.
- Load from booked sessions in the scheduler instead of the mock caseload numbers.
- The audit log exported to the data lake, joined with what happened next.

## 4. Outcome metrics and tuning

What to watch, per state and per appointment type, weekly:

| Metric | Definition | What it tells |
|---|---|---|
| Time to first appointment | days from intake to the first session held | whether the availability weight does its job |
| In-network match rate | share of bookings with an in-network clinician (self-pay excluded) | whether the insurance weight does its job |
| Clinician load spread | the spread of load ratios across clinicians, and the share of clinicians above 90% | whether load balancing prevents funneling |
| Re-match rate | share of patients who switch within 60 days | whether matches fit |
| First-session no-show rate | share of first sessions missed | whether slots fit the patient's life, and whether "soonest" was too soon |

How the weights would be tuned from them:

1. Each audit row already carries the `rules_version`, the intake, the ranked list, the scores and the bookings made from it; joined with the outcomes above, every booking can be traced to the weights that produced it.
2. A proposed change is first replayed on past requests: the new weights rank the same intakes, and the differences are read (who moves, by how much).
3. If the replay looks right, the new version runs for a share of new patients next to the old one, and the metrics are compared after enough first appointments.
4. One change at a time. For example: if the no-show rate is high for openings within the hour, lower the real-time tier toward the 24-hour tier; if load spread widens, raise the load weight; if the in-network rate falls, raise insurance.
5. The state license and the other hard rules are never tuned.

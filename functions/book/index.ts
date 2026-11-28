// POST /book — mock scheduling integration: books the clinician's next opening and records the assignment,
// which counts toward that clinician's load for the booking window (7 days; one hour on the live demo).
import { bookingWindowHours, bookingWindowStart, clinicians, settings } from "../../src/server/data";
import { json, newId, preflight, safely, type Env, methodNotAllowed } from "../../src/server/http";
import { mockScheduler } from "../../src/server/scheduling";
import { addAssignment, assignedCounts, matchExists, writeBooking } from "../../src/server/store";

export const onRequestPost: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return json({ error: "request body must be valid JSON", field: "body" }, 400);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return json({ error: "request body must be a JSON object", field: "body" }, 400);
    const body = raw as { clinician_id?: unknown; match_id?: unknown };
    const c = clinicians.find((x) => x.id === body.clinician_id);
    if (!c) return json({ error: "unknown clinician_id", field: "clinician_id" }, 400);
    if (settings.overrides.paused_clinician_ids.includes(c.id) || !c.accepting_new_patients)
      return json({ error: "this clinician is not taking new patients", field: "clinician_id" }, 409);
    // Optional: the match the patient booked from, so the audit shows their choice. It must be a logged match.
    let matchId: string | null = null;
    if (body.match_id !== undefined && body.match_id !== null) {
      if (typeof body.match_id !== "string" || !/^m_[0-9a-f]{12}$/.test(body.match_id) || !(await matchExists(env, body.match_id)))
        return json({ error: "unknown match_id", field: "match_id" }, 400);
      matchId = body.match_id;
    }
    const now = new Date();
    const assigned = (await assignedCounts(env, bookingWindowStart(env, now)))[c.id] ?? 0;
    const booking = await mockScheduler.book(c, assigned, now, settings);
    await addAssignment(env, { id: newId("a"), clinician_id: c.id, at: now.toISOString(), slot: booking.slot });
    await writeBooking(env, { id: newId("b"), at: now.toISOString(), match_id: matchId, clinician_id: c.id, slot: booking.slot });
    return json({ ...booking, full_name: c.full_name, credential: c.credential, match_id: matchId, counts_for_hours: bookingWindowHours(env) });
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

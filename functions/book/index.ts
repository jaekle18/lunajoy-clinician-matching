// POST /book — mock scheduling integration: books the clinician's next opening and records the assignment,
// which counts toward that clinician's load for the next 7 days (load balancing).
import { clinicians, settings } from "../../src/server/data";
import { json, newId, preflight, safely, type Env, methodNotAllowed } from "../../src/server/http";
import { mockScheduler } from "../../src/server/scheduling";
import { addAssignment, assignedCounts } from "../../src/server/store";

export const onRequestPost: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    let body: { clinician_id?: unknown };
    try {
      body = await request.json();
    } catch {
      return json({ error: "request body must be valid JSON", field: "body" }, 400);
    }
    const c = clinicians.find((x) => x.id === body.clinician_id);
    if (!c) return json({ error: "unknown clinician_id", field: "clinician_id" }, 400);
    if (settings.overrides.paused_clinician_ids.includes(c.id) || !c.accepting_new_patients)
      return json({ error: "this clinician is not taking new patients", field: "clinician_id" }, 409);
    const now = new Date();
    const since = new Date(now.getTime() - settings.load.assignment_window_days * 24 * 3600 * 1000).toISOString();
    const assigned = (await assignedCounts(env, since))[c.id] ?? 0;
    const booking = await mockScheduler.book(c, assigned, now, settings);
    await addAssignment(env, { id: newId("a"), clinician_id: c.id, at: now.toISOString(), slot: booking.slot });
    return json({ ...booking, full_name: c.full_name, credential: c.credential });
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

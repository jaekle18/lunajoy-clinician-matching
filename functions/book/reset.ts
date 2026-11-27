// POST /book/reset — care team only (reviewer key): clears the demo's bookings so the worked examples hold again.
// The audit log is kept.
import { isCareTeam, json, preflight, safely, type Env } from "../../src/server/http";
import { clearAssignments } from "../../src/server/store";

export const onRequestPost: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    if (!isCareTeam(request, env)) return json({ error: "reviewer key required", field: "x-reviewer-key" }, 401);
    const removed = await clearAssignments(env);
    return json({ reset: true, bookings_removed: removed });
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

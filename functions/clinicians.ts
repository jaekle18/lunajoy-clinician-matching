// GET /clinicians — the clinician mock data. Optional ?state=FL filter.
// With the reviewer key (care-team view) each record also carries its current load.
import { effectiveOffset, loadRatio, normalizeState } from "../src/engine/match";
import { nextOpening } from "../src/engine/time";
import { clinicians, settings } from "../src/server/data";
import { isCareTeam, json, preflight, safely, type Env, methodNotAllowed } from "../src/server/http";
import { assignedCounts } from "../src/server/store";

export const onRequestGet: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    const q = new URL(request.url).searchParams;
    let list = clinicians;
    if (q.get("state")) {
      const code = normalizeState(q.get("state"), settings);
      if (!code) return json({ error: `unknown state: ${q.get("state")}`, field: "state" }, 400);
      list = list.filter((c) => c.licensed_states.includes(code));
    }
    const now = new Date();
    const since = new Date(now.getTime() - settings.load.assignment_window_days * 24 * 3600 * 1000).toISOString();
    const counts = await assignedCounts(env, since);
    const paused = new Set(settings.overrides.paused_clinician_ids);
    const opening = (c: (typeof list)[number]) => nextOpening(now, effectiveOffset(c, counts[c.id] ?? 0, settings)).toISOString();
    if (!isCareTeam(request, env)) {
      // Patient-safe view: caseloads and raw scheduling inputs are internal (backend-only) data.
      return json({
        count: list.length,
        clinicians: list.map(({ weekly_capacity_hours, booked_hours_this_week, next_opening_offset_minutes, ...pub }) => ({
          ...pub,
          paused: paused.has(pub.id),
          next_available: opening({ weekly_capacity_hours, booked_hours_this_week, next_opening_offset_minutes, ...pub }),
        })),
      });
    }
    return json({
      count: list.length,
      paused_clinician_ids: settings.overrides.paused_clinician_ids,
      clinicians: list.map((c) => ({
        ...c,
        paused: paused.has(c.id),
        next_available: opening(c),
        assigned_last_7_days: counts[c.id] ?? 0,
        load_ratio: Math.round(loadRatio(c, counts[c.id] ?? 0, settings) * 100) / 100,
      })),
    });
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

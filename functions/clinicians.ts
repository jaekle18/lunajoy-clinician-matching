// GET /clinicians — the clinician mock data. Optional ?state=FL filter.
// With the reviewer key (care-team view) each record also carries its current load.
import { loadRatio, normalizeState } from "../src/engine/match";
import { clinicians, settings } from "../src/server/data";
import { isCareTeam, json, preflight, safely, type Env } from "../src/server/http";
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
    if (!isCareTeam(request, env)) return json({ count: list.length, clinicians: list });
    const since = new Date(Date.now() - settings.load.assignment_window_days * 24 * 3600 * 1000).toISOString();
    const counts = await assignedCounts(env, since);
    return json({
      count: list.length,
      paused_clinician_ids: settings.overrides.paused_clinician_ids,
      clinicians: list.map((c) => ({
        ...c,
        assigned_last_7_days: counts[c.id] ?? 0,
        load_ratio: Math.round(loadRatio(c, counts[c.id] ?? 0, settings) * 100) / 100,
      })),
    });
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

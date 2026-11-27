// GET /match/explain — a plain-language explanation of the top match.
// Same fields as POST /match, as query parameters; lists are comma-separated.
// Example: /match/explain?state=FL&language=Spanish&gender_preference=female&insurance_provider=Aetna
//          &appointment_type=therapy&clinical_needs=anxiety,perinatal&preferred_time_slots=mornings&urgency_level=immediate
import { explainTopMatch } from "../../src/engine/match";
import { settings } from "../../src/server/data";
import { json, preflight, safely, type Env, methodNotAllowed } from "../../src/server/http";
import { runMatch } from "../../src/server/run";

const LISTS = ["clinical_needs", "preferred_time_slots", "exclude_clinician_ids"];

export const onRequestGet: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    const q = new URL(request.url).searchParams;
    const body: Record<string, unknown> = {};
    for (const [k, v] of q.entries()) {
      if (k === "key") continue;
      body[k] = LISTS.includes(k) ? v.split(",").map((s) => s.trim()).filter(Boolean) : v;
    }
    const out = await runMatch(env, body, { careTeam: false, source: "explain" });
    if (out.status === 400) return json(out.body, 400);
    const top = out.body.results[0];
    return json({
      match_id: out.body.match_id,
      status: out.body.status,
      explanation: explainTopMatch(out.body, settings),
      top_match: top ? { clinician_id: top.clinician_id, full_name: top.full_name, credential: top.credential, matching_score: top.matching_score } : null,
    });
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

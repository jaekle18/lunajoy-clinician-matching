// /match/explain — a plain-language explanation of the top match.
// POST: the same JSON body as POST /match. Use it for real requests: the patient's answers (clinical needs included)
//       travel in the body and never appear in a web address, where servers and browsers keep a record of it.
// GET:  the same fields as query parameters (lists comma-separated), the form the challenge names; fine for the demo.
// Example: /match/explain?state=FL&language=Spanish&gender_preference=female&insurance_provider=Aetna
//          &appointment_type=therapy&clinical_needs=anxiety,perinatal&preferred_time_slots=mornings&urgency_level=immediate
import { explainTopMatch } from "../../src/engine/match";
import { settings } from "../../src/server/data";
import { json, preflight, safely, type Env, methodNotAllowed } from "../../src/server/http";
import { logInvalidBody, runMatch } from "../../src/server/run";

const LISTS = ["clinical_needs", "preferred_time_slots", "exclude_clinician_ids"];

async function explain(env: Env, body: unknown): Promise<Response> {
  const out = await runMatch(env, body, { careTeam: false, source: "explain" });
  if (out.status === 400) return json(out.body, 400);
  const top = out.body.results[0];
  return json({
    match_id: out.body.match_id,
    status: out.body.status,
    explanation: explainTopMatch(out.body, settings),
    top_match: top ? { clinician_id: top.clinician_id, full_name: top.full_name, credential: top.credential, matching_score: top.matching_score } : null,
  });
}

export const onRequestPost: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      await logInvalidBody(env, "explain");
      return json({ error: "request body must be valid JSON", field: "body" }, 400);
    }
    return explain(env, body);
  });

export const onRequestGet: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    const q = new URL(request.url).searchParams;
    const body: Record<string, unknown> = {};
    for (const [k, v] of q.entries()) {
      if (k === "key") continue;
      body[k] = LISTS.includes(k) ? v.split(",").map((s) => s.trim()).filter(Boolean) : v;
    }
    return explain(env, body);
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

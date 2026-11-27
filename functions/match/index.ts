// POST /match — returns the ranked clinicians for a patient intake.
import { isCareTeam, json, preflight, safely, type Env } from "../../src/server/http";
import { runMatch } from "../../src/server/run";

export const onRequestPost: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "request body must be valid JSON", field: "body" }, 400);
    }
    const out = await runMatch(env, body, { careTeam: isCareTeam(request, env), source: "match" });
    return json(out.body, out.status);
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

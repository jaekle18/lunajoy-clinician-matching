// GET /audit — the latest match outcomes, for auditing and compliance. Care team only (reviewer key).
import { isCareTeam, json, preflight, safely, type Env, methodNotAllowed } from "../src/server/http";
import { readAudit } from "../src/server/store";

export const onRequestGet: PagesFunction<Env> = ({ request, env }) =>
  safely(async () => {
    if (!isCareTeam(request, env)) return json({ error: "reviewer key required", field: "x-reviewer-key" }, 401);
    const limit = Math.min(100, Math.max(1, Number(new URL(request.url).searchParams.get("limit") ?? 20) || 20));
    const { total, rows } = await readAudit(env, limit);
    return json({ total, showing: rows.length, rows });
  });

export const onRequestOptions: PagesFunction<Env> = async () => preflight();

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

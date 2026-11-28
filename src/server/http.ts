// Small HTTP helpers shared by every route: JSON answers (errors included), CORS, the reviewer key.
export interface Env {
  DB?: D1Database;
  REVIEWER_KEY?: string;
  /** A shared demo sets this (the live app: 1), so one visitor's booking counts for hours, not the 7-day week. */
  BOOKING_WINDOW_HOURS?: string;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-reviewer-key",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS },
  });
}

export const preflight = () => new Response(null, { status: 204, headers: CORS });

/** Every route answers JSON, even when something unexpected breaks (never an HTML error page). */
export async function safely(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: String(err) }));
    return json({ error: "internal error", field: "server" }, 500);
  }
}

/** Care-team access: the reviewer key in the x-reviewer-key header (or ?key= for a browser). */
export function isCareTeam(request: Request, env: Env): boolean {
  const expected = env.REVIEWER_KEY;
  if (!expected) return false;
  const given = request.headers.get("x-reviewer-key") ?? new URL(request.url).searchParams.get("key") ?? "";
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export const methodNotAllowed = () => json({ error: "method not allowed", field: "method" }, 405);

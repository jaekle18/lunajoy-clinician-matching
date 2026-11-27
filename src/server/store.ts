// Persistence: the audit log and the assignments (bookings) that feed load balancing.
// Cloudflare D1 (SQLite) when the DB binding exists; an in-memory fallback otherwise (tests, quick local runs).
import type { Env } from "./http";

export interface AuditRow {
  id: string;
  at: string;
  rules_version: string;
  status: "ok" | "no_match" | "invalid";
  request: unknown;
  result: { clinician_id: string; score: number }[];
  relaxed: string[];
}

const memoryAudit: AuditRow[] = [];
const memoryAssignments: { id: string; clinician_id: string; at: string; slot: string }[] = [];

export async function writeAudit(env: Env, row: AuditRow): Promise<void> {
  if (!env.DB) {
    memoryAudit.push(row);
    return;
  }
  await env.DB.prepare(
    "INSERT INTO match_log (id, at, rules_version, status, request_json, result_json, relaxed_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(row.id, row.at, row.rules_version, row.status, JSON.stringify(row.request), JSON.stringify(row.result), JSON.stringify(row.relaxed))
    .run();
}

export async function readAudit(env: Env, limit: number): Promise<{ total: number; rows: AuditRow[] }> {
  if (!env.DB) return { total: memoryAudit.length, rows: memoryAudit.slice(-limit).reverse() };
  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM match_log").first<{ n: number }>();
  const { results } = await env.DB.prepare(
    "SELECT id, at, rules_version, status, request_json, result_json, relaxed_json FROM match_log ORDER BY at DESC LIMIT ?",
  )
    .bind(limit)
    .all<Record<string, string>>();
  return {
    total: total?.n ?? 0,
    rows: (results ?? []).map((r) => ({
      id: r.id,
      at: r.at,
      rules_version: r.rules_version,
      status: r.status as AuditRow["status"],
      request: JSON.parse(r.request_json),
      result: JSON.parse(r.result_json),
      relaxed: JSON.parse(r.relaxed_json),
    })),
  };
}

export async function addAssignment(env: Env, a: { id: string; clinician_id: string; at: string; slot: string }): Promise<void> {
  if (!env.DB) {
    memoryAssignments.push(a);
    return;
  }
  await env.DB.prepare("INSERT INTO assignments (id, clinician_id, at, slot) VALUES (?, ?, ?, ?)")
    .bind(a.id, a.clinician_id, a.at, a.slot)
    .run();
}

/** Patients assigned per clinician since `sinceIso` (the load-balancing window). */
export async function assignedCounts(env: Env, sinceIso: string): Promise<Record<string, number>> {
  if (!env.DB) {
    const out: Record<string, number> = {};
    for (const a of memoryAssignments) if (a.at >= sinceIso) out[a.clinician_id] = (out[a.clinician_id] ?? 0) + 1;
    return out;
  }
  const { results } = await env.DB.prepare(
    "SELECT clinician_id, COUNT(*) AS n FROM assignments WHERE at >= ? GROUP BY clinician_id",
  )
    .bind(sinceIso)
    .all<{ clinician_id: string; n: number }>();
  const out: Record<string, number> = {};
  for (const r of results ?? []) out[r.clinician_id] = r.n;
  return out;
}

/** A cheap read that proves the database answers and its tables exist (used by /health). */
export async function databaseOk(env: Env): Promise<"ok" | "memory" | string> {
  if (!env.DB) return "memory";
  try {
    await env.DB.prepare("SELECT COUNT(*) AS n FROM match_log").first();
    await env.DB.prepare("SELECT COUNT(*) AS n FROM assignments").first();
    return "ok";
  } catch (e) {
    return `error: ${String(e)}`;
  }
}

/** Care-team reset of the demo's bookings (the audit log is never cleared). Returns how many were removed. */
export async function clearAssignments(env: Env): Promise<number> {
  if (!env.DB) {
    const n = memoryAssignments.length;
    memoryAssignments.length = 0;
    return n;
  }
  const r = await env.DB.prepare("DELETE FROM assignments").run();
  return r.meta?.changes ?? 0;
}

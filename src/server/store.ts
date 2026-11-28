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
  /** Bookings made from this match (GET /audit only): the patient's choice. */
  booked?: Booking[];
}

export interface Booking {
  clinician_id: string;
  slot: string;
  at: string;
}

const memoryAudit: AuditRow[] = [];
const memoryAssignments: { id: string; clinician_id: string; at: string; slot: string }[] = [];
const memoryBookings: (Booking & { id: string; match_id: string | null })[] = [];

/** Appends a booking to the audit (never cleared): which clinician was chosen from which match. */
export async function writeBooking(env: Env, b: Booking & { id: string; match_id: string | null }): Promise<void> {
  if (!env.DB) {
    memoryBookings.push(b);
    return;
  }
  await env.DB.prepare("INSERT INTO booking_log (id, at, match_id, clinician_id, slot) VALUES (?, ?, ?, ?, ?)")
    .bind(b.id, b.at, b.match_id, b.clinician_id, b.slot)
    .run();
}

/** True when a match with this id was logged (a booking may only point at a real match). */
export async function matchExists(env: Env, id: string): Promise<boolean> {
  if (!env.DB) return memoryAudit.some((r) => r.id === id);
  return (await env.DB.prepare("SELECT 1 AS ok FROM match_log WHERE id = ?").bind(id).first()) !== null;
}

async function bookingsFor(env: Env, ids: string[]): Promise<Map<string, Booking[]>> {
  const out = new Map<string, Booking[]>();
  if (ids.length === 0) return out;
  const rows = !env.DB
    ? memoryBookings.filter((b) => b.match_id !== null && ids.includes(b.match_id))
    : ((
        await env.DB.prepare(`SELECT match_id, clinician_id, slot, at FROM booking_log WHERE match_id IN (${ids.map(() => "?").join(", ")}) ORDER BY at`)
          .bind(...ids)
          .all<Booking & { match_id: string }>()
      ).results ?? []);
  for (const b of rows) {
    const list = out.get(b.match_id!) ?? [];
    list.push({ clinician_id: b.clinician_id, slot: b.slot, at: b.at });
    out.set(b.match_id!, list);
  }
  return out;
}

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
  if (!env.DB) {
    const rows = memoryAudit.slice(-limit).reverse();
    const booked = await bookingsFor(env, rows.map((r) => r.id));
    return { total: memoryAudit.length, rows: rows.map((r) => ({ ...r, booked: booked.get(r.id) ?? [] })) };
  }
  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM match_log").first<{ n: number }>();
  const { results } = await env.DB.prepare(
    "SELECT id, at, rules_version, status, request_json, result_json, relaxed_json FROM match_log ORDER BY at DESC LIMIT ?",
  )
    .bind(limit)
    .all<Record<string, string>>();
  const booked = await bookingsFor(env, (results ?? []).map((r) => r.id));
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
      booked: booked.get(r.id) ?? [],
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

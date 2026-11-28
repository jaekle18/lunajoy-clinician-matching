import type { MatchResponse, ValidationError } from "../../src/engine/types";

export interface Meta {
  rules_version: string;
  booking_window_hours?: number;
  states: { code: string; name: string; served: boolean }[];
  languages: string[];
  insurers: string[];
  clinical_needs: { key: string; label: string }[];
  time_slots: { key: string; label: string; hours: string }[];
}

export interface AuditRow {
  id: string;
  at: string;
  status: string;
  rules_version: string;
  request: Record<string, unknown>;
  result: { clinician_id: string; score: number }[];
  relaxed: string[];
  booked?: { clinician_id: string; slot: string; at: string }[];
}

async function call<T>(path: string, init?: RequestInit, key?: string): Promise<{ ok: boolean; status: number; body: T }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers["x-reviewer-key"] = key;
  const r = await fetch(path, { ...init, headers: { ...headers, ...(init?.headers as Record<string, string>) } });
  const body = (await r.json()) as T;
  return { ok: r.ok, status: r.status, body };
}

export const getMeta = () => call<Meta>("/meta");
export const postMatch = (intake: unknown, key?: string) =>
  call<MatchResponse | ValidationError>("/match", { method: "POST", body: JSON.stringify(intake) }, key);
export const postBook = (clinician_id: string, match_id?: string) =>
  call<{ booked?: boolean; slot?: string; full_name?: string; error?: string }>("/book", {
    method: "POST",
    body: JSON.stringify({ clinician_id, match_id }),
  });
export const getAudit = (key: string) => call<{ total: number; rows: AuditRow[]; error?: string }>("/audit?limit=12", undefined, key);
export const resetBookings = (key: string) =>
  call<{ reset?: boolean; bookings_removed?: number; error?: string }>("/book/reset", { method: "POST", body: "{}" }, key);

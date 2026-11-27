// GET /health — the watchman's target: runs one fixed match on the mock data (bookings left out)
// and one database read. 200 only when both are right.
import { matchClinicians } from "../src/engine/match";
import { clinicians, settings } from "../src/server/data";
import { json, safely, type Env, methodNotAllowed } from "../src/server/http";
import { databaseOk } from "../src/server/store";

const FIXED = {
  state: "FL", language: "Spanish", gender_preference: "female" as const, insurance_provider: "Aetna",
  appointment_type: "therapy" as const, clinical_needs: ["anxiety", "perinatal"], preferred_time_slots: ["mornings" as const],
  urgency_level: "immediate" as const,
};

export const onRequestGet: PagesFunction<Env> = ({ env }) =>
  safely(async () => {
    const res = matchClinicians(FIXED, clinicians, settings, { now: new Date(), assignedCounts: {} });
    const top = res.results[0];
    const db = await databaseOk(env);
    const matchOk = top?.clinician_id === "c_001" && top.matching_score === 93;
    const ok = matchOk && (db === "ok" || db === "memory");
    return json(
      { ok, rules_version: settings.rules_version, fixed_match: { top: top?.full_name ?? null, score: top?.matching_score ?? null, ok: matchOk }, database: db, clinicians: clinicians.length },
      ok ? 200 : 503,
    );
  });

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

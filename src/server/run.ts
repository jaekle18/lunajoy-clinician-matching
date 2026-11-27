// One match, end to end, as the routes run it: validate, read recent assignments, match, write the audit row.
import { isSelfPay, knownInsurers, matchClinicians, SELF_PAY, validateIntake } from "../engine/match";
import type { MatchResponse, ValidationError } from "../engine/types";
import { clinicians, settings } from "./data";
import { newId, type Env } from "./http";
import { assignedCounts, writeAudit } from "./store";

export async function runMatch(
  env: Env,
  body: unknown,
  opts: { careTeam: boolean; source: "match" | "explain"; now?: Date },
): Promise<{ status: 200; body: MatchResponse } | { status: 400; body: ValidationError }> {
  const now = opts.now ?? new Date();
  const id = newId("m");
  const v = validateIntake(body, settings);
  if ("error" in v) {
    await writeAudit(env, {
      id, at: now.toISOString(), rules_version: settings.rules_version, status: "invalid",
      // Only which field failed: the value a client typed is never stored.
      request: { source: opts.source, field: v.field }, result: [], relaxed: [],
    });
    return { status: 400, body: v };
  }
  const since = new Date(now.getTime() - settings.load.assignment_window_days * 24 * 3600 * 1000).toISOString();
  const counts = await assignedCounts(env, since);
  const res = matchClinicians(v.intake, clinicians, settings, { now, assignedCounts: counts, includeBreakdown: opts.careTeam, matchId: id }, v.notes);
  // The intake is structured data only: no name, contact detail or free text is accepted or stored.
  // Language and insurer are logged by their directory names; anything typed that is not in the directory is "other".
  const canon = (value: string, known: string[]) => known.find((k) => k.toLowerCase() === value.toLowerCase()) ?? "other";
  const languages = settings.supported_languages;
  await writeAudit(env, {
    id, at: now.toISOString(), rules_version: settings.rules_version, status: res.status,
    request: {
      source: opts.source,
      ...v.intake,
      language: canon(v.intake.language, languages),
      insurance_provider: isSelfPay(v.intake.insurance_provider) ? SELF_PAY : canon(v.intake.insurance_provider, knownInsurers(clinicians)),
    },
    result: res.results.map((r) => ({ clinician_id: r.clinician_id, score: r.matching_score })),
    relaxed: res.relaxed.map((r) => r.wish),
  });
  return { status: 200, body: res };
}

/** A request whose body is not JSON at all: logged as invalid, with nothing of what was sent. */
export async function logInvalidBody(env: Env, source: "match" | "book"): Promise<void> {
  await writeAudit(env, {
    id: newId("m"), at: new Date().toISOString(), rules_version: settings.rules_version, status: "invalid",
    request: { source, field: "body" }, result: [], relaxed: [],
  });
}

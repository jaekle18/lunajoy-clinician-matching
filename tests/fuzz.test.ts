// Randomized intakes against the real mock data: the engine must never throw and the invariants must hold for all of them.
import { describe, expect, it } from "vitest";
import cliniciansJson from "../data/clinicians.json";
import settingsJson from "../data/settings.json";
import { matchClinicians, roundScore, validateIntake } from "../src/engine/match";
import type { Clinician, Settings } from "../src/engine/types";

const clinicians = cliniciansJson as Clinician[];
const settings = settingsJson as unknown as Settings;
const byId = new Map(clinicians.map((c) => [c.id, c]));

// Deterministic pseudo-random numbers, so a failure can be replayed.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe("fuzz: 3,000 random intakes", () => {
  it("never throws; every result is licensed, scored 0-100, sorted, explained; medication only prescribers; a dropped wish named and paid for; the care-team numbers add up", () => {
    const r = rng(20261127);
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    const states = Object.keys(settings.all_states);
    const languages = [...new Set(clinicians.flatMap((c) => c.languages)), "Portuguese", "Tagalog"];
    const insurers = [...new Set(clinicians.flatMap((c) => c.insurance_accepted)), "Self-pay", "Unknown Plan"];
    const needs = Object.keys(settings.clinical_needs);
    const slots = ["mornings", "afternoons", "evenings", "weekends"];
    let results = 0;
    for (let i = 0; i < 3000; i++) {
      const body = {
        state: pick(states),
        language: pick(languages),
        gender_preference: pick(["no_preference", "female", "male", "non_binary"]),
        insurance_provider: pick(insurers),
        appointment_type: pick(["therapy", "medication"]),
        clinical_needs: needs.filter(() => r() < 0.2),
        preferred_time_slots: slots.filter(() => r() < 0.3),
        urgency_level: pick(["immediate", "flexible"]),
        exclude_clinician_ids: r() < 0.1 ? [pick(clinicians).id] : [],
      };
      const v = validateIntake(body, settings);
      expect("intake" in v).toBe(true);
      if (!("intake" in v)) continue;
      const counts: Record<string, number> = {};
      if (r() < 0.3) for (const c of clinicians) if (r() < 0.2) counts[c.id] = Math.floor(r() * 12);
      const now = new Date(Date.UTC(2026, 10, 28, Math.floor(r() * 24), Math.floor(r() * 60)));
      const res = matchClinicians(v.intake, clinicians, settings, { now, assignedCounts: counts, includeBreakdown: true }, v.notes);
      const prescribers = settings.roles_by_appointment_type.medication;
      for (let k = 0; k < res.results.length; k++) {
        const m = res.results[k];
        const c = byId.get(m.clinician_id)!;
        results++;
        expect(c.licensed_states).toContain(res.state);
        expect(settings.overrides.paused_clinician_ids).not.toContain(m.clinician_id);
        expect(body.exclude_clinician_ids).not.toContain(m.clinician_id);
        expect(Number.isInteger(m.matching_score) && m.matching_score >= 0 && m.matching_score <= 100).toBe(true);
        expect(m.explanation.length).toBeGreaterThan(10);
        if (body.appointment_type === "medication") expect(prescribers).toContain(c.role);
        else expect(prescribers).not.toContain(c.role);
        if (k > 0) expect(res.results[k - 1].matching_score).toBeGreaterThanOrEqual(m.matching_score);
        if (!res.relaxed.some((x) => x.wish === "language")) expect(c.languages.map((l) => l.toLowerCase())).toContain(body.language.toLowerCase());
        if (body.gender_preference !== "no_preference" && !res.relaxed.some((x) => x.wish === "gender_preference")) expect(c.gender).toBe(body.gender_preference);
        // A dropped wish the clinician misses is named on the card and costs its points (the score can never claim a full fit).
        const dropLang = res.relaxed.some((x) => x.wish === "language") && !c.languages.some((l) => l.toLowerCase() === body.language.toLowerCase());
        const dropGender = res.relaxed.some((x) => x.wish === "gender_preference") && c.gender !== body.gender_preference;
        if (dropLang) expect(m.explanation).toMatch(new RegExp(`\\(you asked for ${body.language}\\)|Does not speak ${body.language}`));
        if (dropGender) expect(m.explanation).toContain("clinician (you asked for ");
        if (!dropLang && !dropGender) expect(m.explanation).not.toContain("you asked for");
        // Every need asked for and not treated, and every time asked for and not offered, is named on the card.
        const missedNeeds = body.appointment_type === "therapy" ? body.clinical_needs.filter((n) => !c.specialties.includes(n)) : [];
        const missedSlots = body.preferred_time_slots.filter((s) => !c.time_slots.includes(s as never));
        if (missedNeeds.length > 0) expect(m.explanation).toContain("Not a specialist in ");
        else expect(m.explanation).not.toContain("Not a specialist in ");
        if (missedSlots.length > 0) expect(m.explanation).toContain("Does not offer ");
        else expect(m.explanation).not.toContain("Does not offer ");
        const share = (dropLang ? settings.wish_penalty_share.language : 0) + (dropGender ? settings.wish_penalty_share.gender_preference : 0);
        expect(m.matching_score).toBeLessThanOrEqual(Math.round(100 * (1 - share)));
        // The care-team numbers add up: the parts as shown, less the points off as shown, round to the score.
        const b = m.score_breakdown!;
        const partsC = [b.availability, b.insurance, b.clinical_needs, b.time_slots, b.load].reduce((a, x) => a + Math.round(x * 100), 0);
        const offC = Math.round(b.wish_penalty * 100);
        expect(b.wishes_not_met.reduce((a, w) => a + Math.round(w.points * 100), 0)).toBe(offC);
        expect(roundScore((partsC - offC) / 100)).toBe(m.matching_score);
      }
      if (!(body.state in settings.states)) expect(res.status).toBe("no_match");
    }
    expect(results).toBeGreaterThan(1000);
  });
});

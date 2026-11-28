import { describe, expect, it } from "vitest";
import cliniciansJson from "../data/clinicians.json";
import settingsJson from "../data/settings.json";
import { explainTopMatch, matchClinicians, roundScore, validateIntake } from "../src/engine/match";
import { formatDay, formatLocal, nextOpening } from "../src/engine/time";
import type { Clinician, MatchResponse, PatientIntake, Settings } from "../src/engine/types";
import { bookingWindowHours, bookingWindowStart } from "../src/server/data";
import { runMatch } from "../src/server/run";
import { addAssignment, assignedCounts, clearAssignments, matchExists, readAudit, writeBooking } from "../src/server/store";

const clinicians = cliniciansJson as Clinician[];
const settings = settingsJson as unknown as Settings;
// A fixed "now" (Sat 28 Nov 2026, 10:00 AM Eastern) so every worked example holds at any hour of any day.
const NOW = new Date("2026-11-28T15:00:00Z");

function run(body: Record<string, unknown>, counts: Record<string, number> = {}, data = clinicians): MatchResponse {
  const v = validateIntake(body, settings);
  if ("error" in v) throw new Error(`invalid intake: ${v.error}`);
  return matchClinicians(v.intake, data, settings, { now: NOW, assignedCounts: counts, includeBreakdown: true }, v.notes);
}

const EXAMPLE_1 = {
  state: "FL", language: "Spanish", gender_preference: "female", insurance_provider: "Aetna",
  appointment_type: "therapy", clinical_needs: ["anxiety", "perinatal"], preferred_time_slots: ["mornings"], urgency_level: "immediate",
};
const EXAMPLE_2 = {
  state: "GA", language: "English", gender_preference: "no_preference", insurance_provider: "Medicaid",
  appointment_type: "medication", clinical_needs: [], preferred_time_slots: ["evenings"], urgency_level: "flexible",
};

/** The invariant behind the whole product: nobody is ever shown a clinician who is not licensed in their state. */
function stateRuleViolations(res: MatchResponse, truth: Clinician[]): string[] {
  const byId = new Map(truth.map((c) => [c.id, c]));
  return res.results.filter((r) => !byId.get(r.clinician_id)?.licensed_states.includes(res.state)).map((r) => r.clinician_id);
}

describe("worked examples (docs/matching-logic.md)", () => {
  it("example 1: Florida, Spanish, female, Aetna, therapy, immediate -> Ana Torres 93 first, Laura Kim 51", () => {
    const res = run(EXAMPLE_1);
    expect(res.status).toBe("ok");
    expect(res.results[0].full_name).toBe("Ana Torres");
    expect(res.results[0].matching_score).toBe(93);
    expect(res.results[0].availability).toBe(true);
    const laura = res.results.find((r) => r.full_name === "Laura Kim");
    expect(laura?.matching_score).toBe(51);
    expect(laura?.explanation).toContain("Out of network with Aetna");
  });

  it("example 2: Georgia, Medicaid, medication -> Rachel Green 73 first, James Patel 57 second", () => {
    const res = run(EXAMPLE_2);
    expect(res.results.map((r) => [r.full_name, r.matching_score]).slice(0, 2)).toEqual([
      ["Rachel Green", 73],
      ["James Patel", 57],
    ]);
  });

  it("example 3: Ohio is not served -> no list, a care-team message, the state rule is not relaxed", () => {
    const res = run({ ...EXAMPLE_1, state: "Ohio" });
    expect(res.status).toBe("no_match");
    expect(res.results).toHaveLength(0);
    expect(res.message).toBe("No LunaJoy clinician is licensed in Ohio yet. Our care team can follow up.");
  });

  it("rounds half up: 92.5 -> 93 and 56.5 -> 57", () => {
    expect(roundScore(92.5)).toBe(93);
    expect(roundScore(56.5)).toBe(57);
    expect(roundScore(50.4)).toBe(50);
    expect(roundScore(56.49999999999999)).toBe(57); // floating-point noise around a true half
  });
});

describe("hard rules", () => {
  it("every result in every served state is licensed there, for both appointment types", () => {
    for (const state of Object.keys(settings.states)) {
      for (const appointment_type of ["therapy", "medication"]) {
        const res = run({ ...EXAMPLE_1, state, appointment_type, gender_preference: "no_preference", language: "English" });
        expect(stateRuleViolations(res, clinicians)).toEqual([]);
      }
    }
  });

  it("NEGATIVE CONTROL: the state check catches an engine that ignores licenses", () => {
    // Plant the bug: pretend every clinician is licensed wherever the patient lives.
    const broken = clinicians.map((c) => ({ ...c, licensed_states: [...c.licensed_states, "FL"] }));
    const res = run({ ...EXAMPLE_1, gender_preference: "no_preference" }, {}, broken);
    expect(stateRuleViolations(res, clinicians).length).toBeGreaterThan(0);
  });

  it("medication: clinical needs are hidden/ignored and only prescribers are matched", () => {
    const res = run({ ...EXAMPLE_2, clinical_needs: ["anxiety"] });
    expect(res.notes.join(" ")).toContain("not used for medication");
    const prescribers = settings.roles_by_appointment_type.medication;
    for (const r of res.results) expect(prescribers).toContain(r.role);
    for (const r of res.results) expect(r.overlapping_attributes.some((a) => a.startsWith("clinical_need"))).toBe(false);
  });

  it("therapy: only therapists and psychologists are matched", () => {
    const res = run({ ...EXAMPLE_1, gender_preference: "no_preference", language: "English" });
    for (const r of res.results) expect(["therapist", "psychologist"]).toContain(r.role);
  });

  it("a clinician paused by the care team is never matched", () => {
    const paused = settings.overrides.paused_clinician_ids[0];
    const c = clinicians.find((x) => x.id === paused)!;
    for (const state of c.licensed_states) {
      const type = settings.roles_by_appointment_type.therapy.includes(c.role) ? "therapy" : "medication";
      const res = run({ ...EXAMPLE_1, state, appointment_type: type, gender_preference: "no_preference", language: "English", clinical_needs: [] });
      expect(res.results.map((r) => r.clinician_id)).not.toContain(paused);
    }
  });

  it("re-matching: an excluded clinician (the one the patient is leaving) is not offered again", () => {
    const res = run({ ...EXAMPLE_1, exclude_clinician_ids: ["c_001"] });
    expect(res.results.map((r) => r.clinician_id)).not.toContain("c_001");
  });

  it("re-matching: an exclusion is read whatever its case or spaces; anything that is not a clinician id is refused, never dropped", () => {
    for (const id of ["C_001", " c_001 "]) {
      const res = run({ ...EXAMPLE_1, exclude_clinician_ids: [id] });
      expect(res.results.map((r) => r.clinician_id)).not.toContain("c_001");
    }
    const tooMany = Array.from({ length: 51 }, (_, i) => `c_${String(i + 1).padStart(3, "0")}`);
    for (const bad of [["c_1"], ["Ana Torres"], [42], "c_001", null, tooMany]) {
      const v = validateIntake({ ...EXAMPLE_1, exclude_clinician_ids: bad }, settings);
      expect("error" in v ? v.field : "accepted").toBe("exclude_clinician_ids");
    }
  });
});

describe("backend prioritization", () => {
  const base: Clinician = {
    id: "t_a", full_name: "Test A", credential: "LCSW", role: "therapist", gender: "female", languages: ["English"],
    licensed_states: ["TX"], insurance_accepted: ["Aetna"], specialties: ["anxiety"], time_slots: ["mornings"],
    next_opening_offset_minutes: 120, weekly_capacity_hours: 30, booked_hours_this_week: 15, accepting_new_patients: true,
  };
  const intake = { state: "TX", language: "English", insurance_provider: "Aetna", appointment_type: "therapy", clinical_needs: ["anxiety"], preferred_time_slots: ["mornings"], urgency_level: "flexible" };

  it("sooner availability ranks higher, all else equal (within 72 h beats 5 days)", () => {
    const res = run(intake, {}, [{ ...base, id: "t_late", next_opening_offset_minutes: 5 * 24 * 60 }, { ...base, id: "t_soon", next_opening_offset_minutes: 48 * 60 }]);
    expect(res.results[0].clinician_id).toBe("t_soon");
  });

  it("in-network ranks higher than out-of-network, all else equal", () => {
    const res = run(intake, {}, [{ ...base, id: "t_out", insurance_accepted: ["Cigna"] }, { ...base, id: "t_in" }]);
    expect(res.results[0].clinician_id).toBe("t_in");
  });

  it("insurer names match whole: 'BCBS' is not 'BCBS Medicaid'", () => {
    const res = run({ ...intake, insurance_provider: "BCBS" }, {}, [{ ...base, insurance_accepted: ["BCBS Medicaid"] }, { ...base, id: "t_other", licensed_states: ["CA"], insurance_accepted: ["BCBS"] }]);
    expect(res.results[0].explanation).toContain("Out of network with BCBS");
  });

  it("immediate urgency weighs availability more than flexible", () => {
    const soon = { ...base, id: "t_soon", next_opening_offset_minutes: 30, insurance_accepted: ["Cigna"] };
    const later = { ...base, id: "t_later", next_opening_offset_minutes: 60 * 60 };
    const flexible = run(intake, {}, [soon, later]);
    const immediate = run({ ...intake, urgency_level: "immediate" }, {}, [soon, later]);
    const gap = (r: MatchResponse) => r.results.find((x) => x.clinician_id === "t_soon")!.score_breakdown!.availability;
    expect(gap(immediate)).toBeGreaterThan(gap(flexible));
  });

  it("load balancing: ten bookings spread across near-equal clinicians; looking alone changes nothing", () => {
    const pool = ["t_1", "t_2", "t_3"].map((id) => ({ ...base, id }));
    const first = run(intake, {}, pool);
    const again = run(intake, {}, pool);
    expect(again.results.map((r) => r.clinician_id)).toEqual(first.results.map((r) => r.clinician_id));
    const counts: Record<string, number> = {};
    const tops: string[] = [];
    for (let i = 0; i < 10; i++) {
      const top = run(intake, counts, pool).results[0].clinician_id; // the patient books the first card
      tops.push(top);
      counts[top] = (counts[top] ?? 0) + 1;
    }
    expect(new Set(tops).size).toBe(3);
    expect(Math.max(...Object.values(counts))).toBeLessThanOrEqual(4);
  });
});

describe("bookings use up availability (real data)", () => {
  it("ten patients like example 1 who each book their first card do not all land on one clinician", () => {
    const counts: Record<string, number> = {};
    const tops: string[] = [];
    for (let i = 0; i < 10; i++) {
      const top = run(EXAMPLE_1, counts).results[0].clinician_id;
      tops.push(top);
      counts[top] = (counts[top] ?? 0) + 1;
    }
    expect(tops[0]).toBe("c_001");
    expect(new Set(tops).size).toBeGreaterThan(1);
  });

  it("a booking pushes the clinician's next opening one average gap later", () => {
    const ana = clinicians.find((c) => c.id === "c_001")!;
    const before = run(EXAMPLE_1, {}).results.find((r) => r.clinician_id === "c_001")!;
    const after = run(EXAMPLE_1, { c_001: 3 }).results.find((r) => r.clinician_id === "c_001")!;
    expect(new Date(after.next_available).getTime()).toBeGreaterThan(new Date(before.next_available).getTime());
    expect(after.matching_score).toBeLessThan(before.matching_score);
    expect(ana.weekly_capacity_hours - ana.booked_hours_this_week).toBe(15); // 15 free sessions -> 672 minutes per booking
  });
});

describe("fallbacks", () => {
  it("no Portuguese-speaking clinician in Georgia: language is relaxed and named", () => {
    const res = run({ ...EXAMPLE_1, state: "GA", language: "Portuguese", gender_preference: "no_preference" });
    expect(res.status).toBe("ok");
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.relaxed.map((r) => r.wish)).toEqual(["language"]);
    expect(res.relaxed[0].message).toContain("No Portuguese-speaking clinician is licensed in Georgia");
  });

  it("only what is needed is relaxed: Portuguese + female in Georgia keeps female and relaxes language alone", () => {
    const res = run({ ...EXAMPLE_1, state: "GA", language: "Portuguese", gender_preference: "female" });
    expect(res.relaxed.map((r) => r.wish)).toEqual(["language"]);
    for (const r of res.results) expect(r.overlapping_attributes).toContain("gender: female");
  });

  it("a relaxed language falls back to English speakers, as the message says", () => {
    const res = run({ ...EXAMPLE_1, state: "GA", language: "Portuguese", gender_preference: "no_preference" });
    const byId = new Map(clinicians.map((c) => [c.id, c]));
    for (const r of res.results) expect(byId.get(r.clinician_id)!.languages).toContain("English");
  });

  it("gender is relaxed before language", () => {
    const res = run({ ...EXAMPLE_1, gender_preference: "non_binary" });
    expect(res.relaxed[0]?.wish).toBe("gender_preference");
    for (const r of res.results) expect(r.overlapping_attributes).toContain("language: Spanish");
  });

  it("a dropped wish takes its share off every card that misses it, the card says so, and the order holds (Georgia, Portuguese)", () => {
    // The "Georgia · Portuguese" example button on the page, as a reviewer runs it.
    const body = {
      state: "GA", language: "Portuguese", gender_preference: "no_preference", insurance_provider: "Aetna",
      appointment_type: "therapy", clinical_needs: ["postpartum"], preferred_time_slots: ["afternoons"], urgency_level: "flexible",
    };
    const res = run(body);
    const zero = { ...settings, wish_penalty_share: { language: 0, gender_preference: 0 } } as Settings;
    const v = validateIntake(body, zero);
    if ("error" in v) throw new Error(v.error);
    const before = matchClinicians(v.intake, clinicians, zero, { now: NOW, assignedCounts: {}, includeBreakdown: true }, v.notes);
    expect(res.results.map((m) => m.clinician_id)).toEqual(before.results.map((m) => m.clinician_id));
    expect(res.results[0].full_name).toBe("Rebecca Allen");
    expect([before.results[0].matching_score, res.results[0].matching_score]).toEqual([86, 69]);
    res.results.forEach((m, i) => {
      expect(m.explanation).toContain("Speaks English (you asked for Portuguese)");
      expect(m.score_breakdown!.wishes_not_met.map((x) => [x.wish, x.share])).toEqual([["language", 0.2]]);
      const b = m.score_breakdown!;
      const parts = b.availability + b.insurance + b.clinical_needs + b.time_slots + b.load;
      expect(Math.abs(parts * 0.8 - m.matching_score)).toBeLessThanOrEqual(0.51);
      expect(Math.abs(parts - b.wish_penalty - m.matching_score)).toBeLessThanOrEqual(0.51);
      expect(m.matching_score).toBeLessThanOrEqual(before.results[i].matching_score);
    });
    const text = explainTopMatch(res, settings);
    expect(text).toContain("score 69 of 100");
    expect(text).toContain("speaks English (you asked for Portuguese)");
  });

  it("a dropped gender wish takes a smaller share than a language, and the card names it (Florida, Spanish, non-binary)", () => {
    const res = run({ ...EXAMPLE_1, gender_preference: "non_binary" });
    expect(res.relaxed.map((r) => r.wish)).toEqual(["gender_preference"]);
    expect(settings.wish_penalty_share.gender_preference).toBeLessThan(settings.wish_penalty_share.language);
    expect(res.results[0].full_name).toBe("Ana Torres");
    expect(res.results[0].matching_score).toBe(83);
    for (const m of res.results) {
      expect(m.explanation).toMatch(/(Female|Male) clinician \(you asked for non-binary\)/);
      expect(m.score_breakdown!.wishes_not_met.map((x) => [x.wish, x.share])).toEqual([["gender_preference", 0.1]]);
    }
  });

  it("only the wish that was dropped costs points: Portuguese + female in Georgia loses the language points only", () => {
    const res = run({ ...EXAMPLE_1, state: "GA", language: "Portuguese", gender_preference: "female" });
    expect(res.results.length).toBeGreaterThan(0);
    for (const m of res.results) {
      expect(m.score_breakdown!.wishes_not_met.map((x) => x.wish)).toEqual(["language"]);
      expect(m.explanation).not.toContain("you asked for female");
    }
  });

  it("a dropped wish never changes the order and never sends a score to 0: every served state, language, gender, type and urgency", () => {
    const zero = { ...settings, wish_penalty_share: { language: 0, gender_preference: 0 } } as Settings;
    const languages = [...new Set(clinicians.flatMap((c) => c.languages)), "Tagalog", "Arabic"];
    // Weak matches too: an insurer nobody takes, and every clinician booked six times (openings pushed out, weeks fuller).
    const busy = Object.fromEntries(clinicians.map((c) => [c.id, 6]));
    let relaxedLists = 0;
    for (const state of Object.keys(settings.states))
      for (const language of languages)
        for (const gender_preference of ["no_preference", "female", "male", "non_binary"])
          for (const appointment_type of ["therapy", "medication"])
            for (const urgency_level of ["immediate", "flexible"])
              for (const insurance_provider of ["Medicare", "Unknown Plan"])
                for (const counts of [{}, busy]) {
              const body = { state, language, gender_preference, insurance_provider, appointment_type, clinical_needs: ["anxiety"], preferred_time_slots: ["weekends"], urgency_level };
              const v = validateIntake(body, settings);
              if ("error" in v) throw new Error(v.error);
              const a = matchClinicians(v.intake, clinicians, settings, { now: NOW, assignedCounts: counts }, v.notes);
              const b = matchClinicians(v.intake, clinicians, zero, { now: NOW, assignedCounts: counts }, v.notes);
              expect(a.results.map((m) => m.clinician_id)).toEqual(b.results.map((m) => m.clinician_id));
              a.results.forEach((m, i) => { if (b.results[i].matching_score > 0) expect(m.matching_score).toBeGreaterThan(0); });
              if (a.relaxed.length > 0) relaxedLists++;
            }
    expect(relaxedLists).toBeGreaterThan(100);
  });

  it("the care-team numbers always add up to the score: every served state, language, gender, type and urgency, with bookings", () => {
    const languages = [...new Set(clinicians.flatMap((c) => c.languages)), "Tagalog"];
    const patterns = [0, 1, 2, 3].map((k) => Object.fromEntries(clinicians.map((c, i) => [c.id, (i * (k + 1)) % 7])));
    let cards = 0;
    for (const state of Object.keys(settings.states))
      for (const language of languages)
        for (const gender_preference of ["no_preference", "female", "male", "non_binary"])
          for (const appointment_type of ["therapy", "medication"])
            for (const urgency_level of ["immediate", "flexible"])
              for (const counts of patterns) {
                const v = validateIntake({ state, language, gender_preference, insurance_provider: "Aetna", appointment_type, clinical_needs: ["anxiety", "trauma", "grief"], preferred_time_slots: ["evenings", "weekends"], urgency_level }, settings);
                if ("error" in v) throw new Error(v.error);
                for (const m of matchClinicians(v.intake, clinicians, settings, { now: NOW, assignedCounts: counts, includeBreakdown: true }, v.notes).results) {
                  const b = m.score_breakdown!;
                  const partsC = [b.availability, b.insurance, b.clinical_needs, b.time_slots, b.load].reduce((a, x) => a + Math.round(x * 100), 0);
                  const offC = Math.round(b.wish_penalty * 100);
                  expect(roundScore((partsC - offC) / 100)).toBe(m.matching_score);
                  expect(b.wishes_not_met.reduce((a, w) => a + Math.round(w.points * 100), 0)).toBe(offC);
                  cards++;
                }
              }
    expect(cards).toBeGreaterThan(5000);
  });

  it("the language line tells the truth: Korean speakers are licensed in Florida but none prescribes", () => {
    const fl = run({ ...EXAMPLE_2, state: "FL", language: "Korean" });
    expect(fl.relaxed.map((r) => r.message)).toEqual([
      "No Korean-speaking clinician in Florida is taking new medication management patients right now: showing clinicians who speak English. Our care team can follow up.",
    ]);
    const ga = run({ ...EXAMPLE_1, state: "GA", language: "Portuguese", gender_preference: "no_preference" });
    expect(ga.relaxed[0].message).toBe("No Portuguese-speaking clinician is licensed in Georgia: showing clinicians who speak English. Our care team can follow up.");
  });

  it("no wish dropped, no points off: the worked examples keep every score", () => {
    for (const m of [...run(EXAMPLE_1).results, ...run(EXAMPLE_2).results]) {
      expect(m.score_breakdown!.wish_penalty).toBe(0);
      expect(m.explanation).not.toContain("you asked for");
    }
  });

  it("everyone booked beyond 7 days: the list still comes, every card says not available", () => {
    const res = run(EXAMPLE_1, {}, clinicians.map((c) => ({ ...c, next_opening_offset_minutes: 10 * 24 * 60 })));
    expect(res.results.length).toBeGreaterThan(0);
    for (const r of res.results) expect(r.availability).toBe(false);
  });
});

describe("validation", () => {
  it("missing state -> a 400-style error naming the field", () => {
    const { state: _omit, ...rest } = EXAMPLE_1;
    expect(validateIntake(rest, settings)).toEqual({ error: "state is required", field: "state" });
  });
  it("state accepts codes and names in any case", () => {
    for (const s of ["fl", "FL", "Florida", "florida"]) {
      const v = validateIntake({ ...EXAMPLE_1, state: s }, settings);
      expect("intake" in v && v.intake.state).toBe("FL");
    }
  });
  it("free text is refused where a name belongs: no e-mails, digits or notes in language or insurer", () => {
    expect(validateIntake({ ...EXAMPLE_1, language: "maria@example.com" }, settings)).toMatchObject({ field: "language" });
    expect(validateIntake({ ...EXAMPLE_1, insurance_provider: "Call me at 555-0100 <script>" }, settings)).toMatchObject({ field: "insurance_provider" });
    expect(validateIntake({ ...EXAMPLE_1, clinical_needs: Array.from({ length: 21 }, () => "anxiety") }, settings)).toMatchObject({ field: "clinical_needs" });
    const ok = validateIntake({ ...EXAMPLE_1, insurance_provider: "PA Health & Wellness", language: "Haitian Creole" }, settings);
    expect("intake" in ok).toBe(true);
  });

  it("unknown time slot and bad appointment type are rejected", () => {
    expect(validateIntake({ ...EXAMPLE_1, preferred_time_slots: ["midnight"] }, settings)).toMatchObject({ field: "preferred_time_slots" });
    expect(validateIntake({ ...EXAMPLE_1, appointment_type: "coaching" }, settings)).toMatchObject({ field: "appointment_type" });
  });
});

describe("names as the directory spells them; spellings people use", () => {
  it("language comes from a fixed list: 'Jane Doe' is refused, 'spanish' becomes 'Spanish', 'Tagalog' is accepted", () => {
    expect(validateIntake({ ...EXAMPLE_1, language: "Jane Doe" }, settings)).toMatchObject({ field: "language" });
    const v = validateIntake({ ...EXAMPLE_1, language: "spanish" }, settings);
    expect("intake" in v && v.intake.language).toBe("Spanish");
    expect("intake" in validateIntake({ ...EXAMPLE_1, language: "Tagalog" }, settings)).toBe(true);
  });
  it("an insurer needs letters ('555-0100' is refused); 'aetna' reads 'In network with Aetna'", () => {
    expect(validateIntake({ ...EXAMPLE_1, insurance_provider: "555-0100" }, settings)).toMatchObject({ field: "insurance_provider" });
    const res = run({ ...EXAMPLE_1, insurance_provider: "aetna" });
    expect(res.results[0].explanation).toContain("In network with Aetna");
  });
  it("D.C. in every common spelling", () => {
    for (const s of ["DC", "dc", "D.C.", "Washington D.C", "Washington, D.C.", "Washington DC", "District of Columbia"]) {
      const v = validateIntake({ ...EXAMPLE_1, state: s }, settings);
      expect("intake" in v && v.intake.state).toBe("DC");
    }
  });
});

describe("time zones (Cloudflare runs in UTC; patients see their own state's time)", () => {
  it("an opening late in the Eastern evening is 'Today' for a Florida patient, even when UTC is already tomorrow", () => {
    const now = new Date("2026-11-28T02:30:00Z"); // 9:30 PM EST on Fri 27 Nov; already Sat 28 Nov in UTC
    const opening = nextOpening(now, 45); // 03:15 UTC = 10:15 PM EST
    expect(formatLocal(opening, now, "America/New_York")).toBe("Today 10:15 PM EST");
    expect(formatLocal(opening, now, "America/Anchorage")).toBe("Today 6:15 PM AKST");
    expect(formatDay(opening, now, "America/New_York")).toBe("today");
    expect(formatDay(new Date(opening.getTime() + 24 * 3600 * 1000), now, "America/New_York")).toBe("tomorrow");
  });
});

describe("every card says what it misses", () => {
  it("a need the clinician does not treat and a time they do not offer are named (example 1)", () => {
    const res = run(EXAMPLE_1);
    const byName = new Map(res.results.map((m) => [m.full_name, m.explanation]));
    expect(byName.get("Ana Torres")).not.toContain("Not a specialist");
    expect(byName.get("Sofia Ramirez")).toContain("Treats anxiety · Not a specialist in perinatal mental health");
    expect(byName.get("Sofia Ramirez")).toContain("Does not offer mornings");
    expect(byName.get("Laura Kim")).toContain("Not a specialist in perinatal mental health");
  });

  it("medication never names clinical needs; a patient who picks no needs or times hears nothing about them", () => {
    for (const m of run(EXAMPLE_2).results) expect(m.explanation).not.toContain("Not a specialist");
    for (const m of run({ ...EXAMPLE_1, clinical_needs: [], preferred_time_slots: [] }).results) {
      expect(m.explanation).not.toContain("Not a specialist");
      expect(m.explanation).not.toContain("Does not offer");
    }
  });
});

describe("explain", () => {
  it("builds one sentence about the top match from templates", () => {
    const text = explainTopMatch(run(EXAMPLE_1), settings);
    expect(text.startsWith("Ana Torres, LMHC is your best match (score 93 of 100): licensed in Florida, in network with Aetna")).toBe(true);
    expect(text).toContain("speaks Spanish");
  });
});

describe("an insurer the directory does not know", () => {
  it("is never repeated back: 'Out of network with your insurer', plus a coverage note", () => {
    const res = run({ ...EXAMPLE_1, insurance_provider: "Chktwo Person" });
    expect(JSON.stringify(res)).not.toContain("Chktwo");
    expect(res.results[0].explanation).toContain("Out of network with your insurer");
    expect(res.notes.join(" ")).toContain("not on our network list");
  });
  it("cash and none count as self-pay and are logged as Self-pay", async () => {
    const env = {};
    for (const ins of ["cash", "none"]) {
      await runMatch(env, { ...EXAMPLE_1, insurance_provider: ins }, { careTeam: false, source: "match", now: NOW });
      const { rows } = await readAudit(env, 1);
      expect((rows[0].request as Record<string, unknown>).insurance_provider).toBe("Self-pay");
    }
  });
});

describe("audit log keeps no typed text", () => {
  it("a refused request is logged with the field name only, never the value sent", async () => {
    const env = {};
    const out = await runMatch(env, { ...EXAMPLE_1, state: "maria.lopez@example.com" }, { careTeam: false, source: "match", now: NOW });
    expect(out.status).toBe(400);
    const { rows } = await readAudit(env, 1);
    expect(rows[0].status).toBe("invalid");
    expect(JSON.stringify(rows[0])).not.toContain("maria");
    expect(rows[0].request).toEqual({ source: "match", field: "state" });
  });
  it("an unknown insurer is logged as 'other'", async () => {
    const env = {};
    await runMatch(env, { ...EXAMPLE_1, insurance_provider: "Call Maria Lopez" }, { careTeam: false, source: "match", now: NOW });
    const { rows } = await readAudit(env, 1);
    expect((rows[0].request as Record<string, unknown>).insurance_provider).toBe("other");
    expect(JSON.stringify(rows[0])).not.toContain("Maria");
  });
});

describe("assignments window (memory store)", () => {
  it("bookings older than 7 days no longer count toward load", async () => {
    const env = {};
    const day = 24 * 3600 * 1000;
    await addAssignment(env, { id: "a1", clinician_id: "t_window", at: new Date(NOW.getTime() - 8 * day).toISOString(), slot: "" });
    await addAssignment(env, { id: "a2", clinician_id: "t_window", at: new Date(NOW.getTime() - 1 * day).toISOString(), slot: "" });
    const counts = await assignedCounts(env, new Date(NOW.getTime() - 7 * day).toISOString());
    expect(counts["t_window"]).toBe(1);
  });
});

describe("the booking window (memory store)", () => {
  it("7 days by default; a demo deployment may set fewer hours; a bad value keeps the 7 days", () => {
    expect(bookingWindowHours({})).toBe(168);
    expect(bookingWindowHours({ BOOKING_WINDOW_HOURS: "1" })).toBe(1);
    for (const bad of ["", "abc", "0", "-5", "1000"]) expect(bookingWindowHours({ BOOKING_WINDOW_HOURS: bad })).toBe(168);
  });
  it("with a one-hour window a booking from two hours ago no longer counts; with the default it does", async () => {
    const hour = 3600 * 1000;
    await addAssignment({}, { id: "h1", clinician_id: "t_hour", at: new Date(NOW.getTime() - 2 * hour).toISOString(), slot: "" });
    await addAssignment({}, { id: "h2", clinician_id: "t_hour", at: new Date(NOW.getTime() - 0.5 * hour).toISOString(), slot: "" });
    const demo = { BOOKING_WINDOW_HOURS: "1" };
    expect((await assignedCounts(demo, bookingWindowStart(demo, NOW)))["t_hour"]).toBe(1);
    expect((await assignedCounts({}, bookingWindowStart({}, NOW)))["t_hour"]).toBe(2);
  });
});

describe("a booking is logged with the match it came from (memory store)", () => {
  it("the audit row of the match shows the clinician booked, and a demo reset does not erase it", async () => {
    const env = {};
    const out = await runMatch(env, EXAMPLE_1, { careTeam: false, source: "match", now: NOW });
    if (out.status !== 200) throw new Error("match failed");
    const id = out.body.match_id;
    expect(await matchExists(env, id)).toBe(true);
    expect(await matchExists(env, "m_000000000000")).toBe(false);
    await writeBooking(env, { id: "b_test", at: NOW.toISOString(), match_id: id, clinician_id: "c_001", slot: "2026-11-28T15:45:00.000Z" });
    await clearAssignments(env);
    const { rows } = await readAudit(env, 5);
    const row = rows.find((r) => r.id === id)!;
    expect(row.booked?.map((b) => b.clinician_id)).toEqual(["c_001"]);
  });
});

export type { PatientIntake };

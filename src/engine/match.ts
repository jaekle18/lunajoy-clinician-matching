// The matching engine: pure functions, no I/O. The API layer (functions/) supplies the clock,
// the clinician directory, the settings and the recent assignment counts, and stores the audit row.
//
// Order of operations
//   1. Validate and normalize the intake.
//   2. Hard rules (never relaxed): licensed in the patient's state, offers the appointment type,
//      accepting new patients, not paused by the care team, not excluded by a re-match.
//   3. Patient wishes (relaxed only when nothing fits, in settings.relax_order): gender, language.
//   4. Weighted score (0-100): availability, insurance, clinical needs, time slots, load; less a share of it for a
//      wish that had to be dropped and this clinician misses (settings.wish_penalty_share), so the score stays honest.
//   5. Rank, explain, return the top N.

import { formatDay, nextOpening } from "./time";
import type {
  AppointmentType,
  Clinician,
  ClinicianMatch,
  GenderPreference,
  MatchResponse,
  PatientIntake,
  RelaxedWish,
  ScoreComponents,
  Settings,
  TimeSlot,
  Urgency,
  ValidationError,
  Wish,
} from "./types";

export const SELF_PAY = "Self-pay";
const SLOTS: TimeSlot[] = ["mornings", "afternoons", "evenings", "weekends"];

export interface MatchContext {
  now: Date;
  /** Patients assigned (booked) per clinician within the booking window (7 days; a demo may set fewer hours). */
  assignedCounts?: Record<string, number>;
  /** Care-team view: include the backend score breakdown. */
  includeBreakdown?: boolean;
  matchId?: string;
}

// ---------------------------------------------------------------- validation and normalization

const norm = (s: unknown) => (typeof s === "string" ? s.trim().toLowerCase() : "");

/** Lower case, punctuation removed, spaces collapsed: "Washington, D.C." -> "washington dc". */
const plain = (s: unknown) =>
  typeof s === "string" ? s.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim() : "";

export function normalizeState(raw: unknown, settings: Settings): string | null {
  const v = plain(raw);
  if (!v) return null;
  for (const [code, name] of Object.entries(settings.all_states)) {
    if (v === code.toLowerCase() || v === plain(name)) return code;
  }
  return settings.state_aliases?.[v] ?? null;
}

function normalizeGender(raw: unknown): GenderPreference | null {
  const v = norm(raw).replace(/[\s-]+/g, "_");
  if (!v || v === "no_preference" || v === "any" || v === "none") return "no_preference";
  if (v === "female" || v === "woman" || v === "f") return "female";
  if (v === "male" || v === "man" || v === "m") return "male";
  if (v === "non_binary" || v === "nonbinary") return "non_binary";
  return null;
}

export function normalizeNeed(raw: unknown, settings: Settings): string | null {
  const v = norm(raw);
  for (const [key, label] of Object.entries(settings.clinical_needs)) {
    if (v === key || v === label.toLowerCase()) return key;
  }
  return null;
}

/** Validates an intake from any client. Returns the normalized intake plus notes, or a 400-style error. */
export function validateIntake(
  body: unknown,
  settings: Settings,
): { intake: PatientIntake; notes: string[] } | ValidationError {
  if (!body || typeof body !== "object") return { error: "request body must be a JSON object", field: "body" };
  const b = body as Record<string, unknown>;
  const notes: string[] = [];

  if (b.state === undefined || b.state === null || b.state === "") return { error: "state is required", field: "state" };
  const state = normalizeState(b.state, settings);
  if (!state) return { error: `unknown state: ${String(b.state).slice(0, 40)}`, field: "state" };

  if (typeof b.language !== "string" || !b.language.trim()) return { error: "language is required", field: "language" };
  // Structured values only: the language comes from a fixed list, so no name, contact detail or note enters here.
  const typedLanguage = b.language.trim().toLowerCase();
  const language = settings.supported_languages.find((l) => l.toLowerCase() === typedLanguage);
  if (!language) return { error: "language is not supported (see GET /meta for the list)", field: "language" };

  const gender = normalizeGender(b.gender_preference);
  if (!gender) return { error: "gender_preference must be female, male, non_binary or no_preference", field: "gender_preference" };

  if (typeof b.insurance_provider !== "string" || !b.insurance_provider.trim())
    return { error: "insurance_provider is required (use \"Self-pay\" if none)", field: "insurance_provider" };
  // An insurer outside the directory is allowed (it counts as out of network), but only as a short name with letters.
  const insurerText = b.insurance_provider.trim();
  if (!/^[\p{L}\p{N} &.'\/-]{2,60}$/u.test(insurerText) || (insurerText.match(/\p{L}/gu) ?? []).length < 2)
    return { error: "insurance_provider must be an insurer name", field: "insurance_provider" };

  const type = norm(b.appointment_type) as AppointmentType;
  if (type !== "therapy" && type !== "medication")
    return { error: "appointment_type must be therapy or medication", field: "appointment_type" };

  const urgency = norm(b.urgency_level ?? "flexible") as Urgency;
  if (urgency !== "immediate" && urgency !== "flexible")
    return { error: "urgency_level must be immediate or flexible", field: "urgency_level" };

  let needs: string[] = [];
  if (b.clinical_needs !== undefined && !Array.isArray(b.clinical_needs))
    return { error: "clinical_needs must be a list", field: "clinical_needs" };
  if (Array.isArray(b.clinical_needs) && b.clinical_needs.length > 20)
    return { error: "clinical_needs has more than 20 entries", field: "clinical_needs" };
  if (Array.isArray(b.clinical_needs)) {
    if (type === "medication" && b.clinical_needs.length > 0) {
      notes.push("Clinical needs are not used for medication appointments; the prescriber reviews them at the first visit.");
    } else {
      for (const n of b.clinical_needs) {
        const key = normalizeNeed(n, settings);
        if (key) needs.push(key);
        else notes.push(`Unknown clinical need "${String(n).slice(0, 40)}" was ignored.`);
      }
      needs = [...new Set(needs)];
    }
  }

  let slots: TimeSlot[] = [];
  if (b.preferred_time_slots !== undefined && !Array.isArray(b.preferred_time_slots))
    return { error: "preferred_time_slots must be a list", field: "preferred_time_slots" };
  if (Array.isArray(b.preferred_time_slots)) {
    for (const s of b.preferred_time_slots) {
      const v = norm(s) as TimeSlot;
      if (SLOTS.includes(v)) slots.push(v);
      else return { error: `unknown time slot: ${String(s).slice(0, 40)}`, field: "preferred_time_slots" };
    }
    slots = [...new Set(slots)];
  }

  // Re-match: the clinicians not to offer again, written like "c_001" (case and spaces do not matter). Anything else is
  // refused, never silently dropped, so a patient is never re-offered the clinician they are leaving.
  let exclude: string[] = [];
  if (b.exclude_clinician_ids !== undefined && !Array.isArray(b.exclude_clinician_ids))
    return { error: "exclude_clinician_ids must be a list", field: "exclude_clinician_ids" };
  if (Array.isArray(b.exclude_clinician_ids)) {
    if (b.exclude_clinician_ids.length > 50)
      return { error: "exclude_clinician_ids has more than 50 entries", field: "exclude_clinician_ids" };
    for (const x of b.exclude_clinician_ids) {
      const id = norm(x);
      if (!/^c_\d{3}$/.test(id)) return { error: `not a clinician id: ${String(x).slice(0, 40)}`, field: "exclude_clinician_ids" };
      exclude.push(id);
    }
    exclude = [...new Set(exclude)];
  }

  return {
    intake: {
      state,
      language,
      gender_preference: gender,
      insurance_provider: b.insurance_provider.trim(),
      appointment_type: type,
      clinical_needs: type === "medication" ? [] : needs,
      preferred_time_slots: slots,
      urgency_level: urgency,
      exclude_clinician_ids: exclude,
    },
    notes,
  };
}

// ---------------------------------------------------------------- scoring

export function isSelfPay(insurance: string): boolean {
  const v = norm(insurance).replace(/[\s_-]+/g, "");
  return v === "selfpay" || v === "none" || v === "cash";
}

/** Exact, whole-name, case-insensitive comparison ("BCBS" never matches "BCBS Medicaid"). */
const sameName = (a: string, b: string) => norm(a) === norm(b);

export function knownInsurers(clinicians: Clinician[]): string[] {
  const set = new Map<string, string>();
  for (const c of clinicians) for (const i of c.insurance_accepted) set.set(norm(i), i);
  return [...set.values()].sort((a, b) => a.localeCompare(b));
}

function availabilityTier(offsetMinutes: number, settings: Settings): { points: number; label: string } {
  for (const t of settings.availability_tiers) if (offsetMinutes <= t.within_minutes) return t;
  return { points: 0, label: "more than 7 days" };
}

/**
 * Minutes until the clinician's next free opening, after the bookings already assigned to them.
 * Each booking takes the next opening; the following one comes one average gap later: a week divided
 * by the sessions still free this week. A busy clinician's openings run out sooner, so real-time
 * availability gets used up and new patients flow to clinicians with room.
 */
export function effectiveOffset(c: Clinician, assigned: number, settings: Settings): number {
  const freeSessions = Math.max(1, (c.weekly_capacity_hours - c.booked_hours_this_week) / settings.load.session_hours);
  const gap = Math.round((7 * 24 * 60) / freeSessions);
  return c.next_opening_offset_minutes + assigned * gap;
}

export function loadRatio(c: Clinician, assigned: number, settings: Settings): number {
  if (c.weekly_capacity_hours <= 0) return 1;
  const hours = c.booked_hours_this_week + assigned * settings.load.session_hours;
  return Math.min(1, Math.max(0, hours / c.weekly_capacity_hours));
}

/** Rounds half up after removing floating-point noise (92.5 -> 93, 56.5 -> 57). */
export function roundScore(x: number): number {
  const clean = Math.round(x * 1e6) / 1e6;
  return Math.floor(clean + 0.5);
}

const NEED_PHRASE = (key: string, settings: Settings) => {
  const label = settings.clinical_needs[key] ?? key;
  return key === "adhd" || key === "ocd" ? label : label.charAt(0).toLowerCase() + label.slice(1);
};

const GENDER_LABEL: Record<string, string> = { female: "Female", male: "Male", non_binary: "Non-binary" };
const GENDER_WORD: Record<string, string> = { female: "female", male: "male", non_binary: "non-binary" };

function joinWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

interface Scored {
  c: Clinician;
  total: number;
  components: ScoreComponents;
  loadRatio: number;
  tierLabel: string;
  offset: number;
  matchedNeeds: string[];
  matchedSlots: TimeSlot[];
  inNetwork: boolean;
}

function score(c: Clinician, intake: PatientIntake, settings: Settings, ctx: MatchContext): Scored {
  const w = settings.weights[intake.appointment_type][intake.urgency_level];
  const assigned = ctx.assignedCounts?.[c.id] ?? 0;
  const offset = effectiveOffset(c, assigned, settings);
  const tier = availabilityTier(offset, settings);

  const selfPay = isSelfPay(intake.insurance_provider);
  const inNetwork = !selfPay && c.insurance_accepted.some((i) => sameName(i, intake.insurance_provider));
  const insurance = selfPay || inNetwork ? 1 : 0;

  const wantedNeeds = intake.clinical_needs ?? [];
  const matchedNeeds = wantedNeeds.filter((n) => c.specialties.includes(n));
  const needs = intake.appointment_type === "medication" ? 0 : wantedNeeds.length === 0 ? 1 : matchedNeeds.length / wantedNeeds.length;

  const wantedSlots = intake.preferred_time_slots ?? [];
  const matchedSlots = wantedSlots.filter((s) => c.time_slots.includes(s));
  const slots = wantedSlots.length === 0 ? 1 : matchedSlots.length / wantedSlots.length;

  const lr = loadRatio(c, assigned, settings);

  const components: ScoreComponents = {
    availability: w.availability * tier.points,
    insurance: w.insurance * insurance,
    clinical_needs: w.clinical_needs * needs,
    time_slots: w.time_slots * slots,
    load: w.load * (1 - lr),
  };
  const total = Object.values(components).reduce((a, b) => a + b, 0);
  return {
    c,
    total,
    components,
    loadRatio: lr,
    tierLabel: tier.label,
    offset,
    matchedNeeds,
    matchedSlots,
    inNetwork,
  };
}

// ---------------------------------------------------------------- the match

export function matchClinicians(
  intakeIn: PatientIntake,
  clinicians: Clinician[],
  settings: Settings,
  ctx: MatchContext,
  notesIn: string[] = [],
): MatchResponse {
  let intake = intakeIn;
  let notes = notesIn;
  // The insurer as the directory spells it ("aetna" -> "Aetna"), so the reasons read cleanly. An insurer the directory
  // does not know is never repeated back: it reads "your insurer", and a note offers a coverage check.
  const knownInsurer = knownInsurers(clinicians).find((i) => sameName(i, intake.insurance_provider));
  const selfPayIntake = isSelfPay(intake.insurance_provider);
  const unknownInsurer = !selfPayIntake && !knownInsurer;
  intake = { ...intake, insurance_provider: selfPayIntake ? SELF_PAY : (knownInsurer ?? intake.insurance_provider) };
  if (unknownInsurer) notes = [...notes, "This insurer is not on our network list yet; every clinician is shown as out of network. Our care team can check your coverage."];

  const stateCode = intake.state;
  const stateName = settings.all_states[stateCode] ?? stateCode;
  const timeZone = settings.states[stateCode]?.time_zone ?? "America/New_York";
  const base = {
    match_id: ctx.matchId ?? "",
    rules_version: settings.rules_version,
    state: stateCode,
    notes: [...notes],
  };

  // 2. Hard rules, never relaxed.
  const roles = settings.roles_by_appointment_type[intake.appointment_type];
  const paused = new Set(settings.overrides.paused_clinician_ids);
  const excluded = new Set(intake.exclude_clinician_ids ?? []);
  const licensed = clinicians.filter((c) => c.licensed_states.includes(stateCode));
  if (licensed.length === 0) {
    return {
      ...base,
      status: "no_match",
      message: `No LunaJoy clinician is licensed in ${stateName} yet. Our care team can follow up.`,
      relaxed: [],
      results: [],
    };
  }
  const eligible = licensed.filter(
    (c) => roles.includes(c.role) && c.accepting_new_patients && !paused.has(c.id) && !excluded.has(c.id),
  );
  if (eligible.length === 0) {
    const kind = intake.appointment_type === "medication" ? "medication management" : "therapy";
    return {
      ...base,
      status: "no_match",
      message: `No clinician licensed in ${stateName} is taking new ${kind} patients right now. Our care team can follow up.`,
      relaxed: [],
      results: [],
    };
  }

  // 3. Wishes, relaxed only when nothing fits: the smallest relaxation wins, in settings.relax_order
  //    (drop gender alone, then language alone, then both). A relaxed language falls back to English speakers.
  const genderOk = (c: Clinician) => c.gender === intake.gender_preference;
  const speaks = (c: Clinician, lang: string) => c.languages.some((l) => sameName(l, lang));
  const wishes: Wish[] = settings.relax_order.filter(
    (w) => w === "language" || intake.gender_preference !== "no_preference",
  );
  const poolWithout = (dropped: Wish[]) =>
    eligible.filter(
      (c) =>
        (dropped.includes("gender_preference") || intake.gender_preference === "no_preference" || genderOk(c)) &&
        (dropped.includes("language") ? speaks(c, "English") : speaks(c, intake.language)),
    );
  const tries: Wish[][] = [[], ...wishes.map((w) => [w]), ...(wishes.length > 1 ? [wishes] : [])];
  let dropped: Wish[] = [];
  let candidates: Clinician[] = [];
  for (const t of tries) {
    candidates = poolWithout(t);
    dropped = t;
    if (candidates.length > 0) break;
  }
  if (candidates.length === 0) {
    // Nobody speaks English either (not the case in today's data): show everyone eligible, both wishes relaxed.
    candidates = eligible;
    dropped = wishes;
  }
  const relaxed: RelaxedWish[] = [];
  for (const wish of settings.relax_order) {
    if (!dropped.includes(wish)) continue;
    if (wish === "gender_preference") {
      const g = intake.gender_preference === "non_binary" ? "non-binary" : intake.gender_preference;
      const also = dropped.includes("language") ? "" : ` who speaks ${intake.language}`;
      relaxed.push({
        wish,
        message: `No ${g} clinician${also} fits this request in ${stateName}: showing clinicians of any gender.`,
      });
    } else {
      // Say why, truthfully: nobody licensed here speaks the language, or those who do cannot take this request.
      const kind = intake.appointment_type === "medication" ? "medication management" : "therapy";
      const why = licensed.some((c) => speaks(c, intake.language))
        ? `No ${intake.language}-speaking clinician in ${stateName} is taking new ${kind} patients right now`
        : `No ${intake.language}-speaking clinician is licensed in ${stateName}`;
      relaxed.push({ wish, message: `${why}: showing clinicians who speak English. Our care team can follow up.` });
    }
  }

  // 4. Score. A wish that had to be dropped takes a share off the score of every card that misses it (a fifth for a
  //    language, a tenth for a gender), and the card says so. A share, not fixed points: a weak match never drops to 0,
  //    and since everyone shown misses the wish alike, the order is exactly the order without it.
  //    Every number is worked out in cents from the parts as the care team sees them, so the parts on the screen,
  //    less the points off, always add up to the score.
  const misses = (c: Clinician): Wish[] =>
    dropped.filter((w) => (w === "language" ? !speaks(c, intake.language) : !genderOk(c)));
  const cents = (x: number) => Math.round(x * 100);
  const scored = candidates.map((c) => {
    const s = score(c, intake, settings, ctx);
    const partsC = {
      availability: cents(s.components.availability),
      insurance: cents(s.components.insurance),
      clinical_needs: cents(s.components.clinical_needs),
      time_slots: cents(s.components.time_slots),
      load: cents(s.components.load),
    };
    const baseC = partsC.availability + partsC.insurance + partsC.clinical_needs + partsC.time_slots + partsC.load;
    const wishes = misses(c);
    const shareSum = Math.min(1, wishes.reduce((a, w) => a + (settings.wish_penalty_share?.[w] ?? 0), 0));
    const penaltyC = Math.round(baseC * shareSum);
    // The points off are split between the wishes by their shares; the last one takes the remainder.
    let left = penaltyC;
    const missed = wishes.map((wish, i) => {
      const share = settings.wish_penalty_share?.[wish] ?? 0;
      const pts = i === wishes.length - 1 ? left : Math.round((penaltyC * share) / (shareSum || 1));
      left -= pts;
      return { wish, share, points: pts / 100 };
    });
    return { ...s, partsC, baseC, missed, penaltyC, finalC: baseC - penaltyC };
  });
  // 5. Rank, explain. A uniform share keeps the order: the score in cents never falls below another's it was above.
  scored.sort(
    (a, b) =>
      roundScore(b.finalC / 100) - roundScore(a.finalC / 100) ||
      b.finalC - a.finalC ||
      b.baseC - a.baseC ||
      a.offset - b.offset ||
      a.loadRatio - b.loadRatio ||
      a.c.id.localeCompare(b.c.id),
  );

  const results: ClinicianMatch[] = scored.slice(0, settings.max_results).map((s) => {
    const opening = nextOpening(ctx.now, s.offset);
    const day = formatDay(opening, ctx.now, timeZone);
    const local = s.offset <= 60 ? "Within the hour" : `${day.charAt(0).toUpperCase()}${day.slice(1)}`;
    const available = s.offset <= settings.available_within_minutes;
    const selfPay = isSelfPay(intake.insurance_provider);

    const reasons: string[] = [`Licensed in ${stateName}`];
    if (selfPay) reasons.push("Self-pay");
    else if (unknownInsurer) reasons.push("Out of network with your insurer");
    else reasons.push(s.inNetwork ? `In network with ${intake.insurance_provider}` : `Out of network with ${intake.insurance_provider}`);
    reasons.push(s.offset <= 60 ? "Available within the hour" : `Next opening ${day}`);
    if (!sameName(intake.language, "English") && s.c.languages.some((l) => sameName(l, intake.language)))
      reasons.push(`Speaks ${intake.language}`);
    else if (s.missed.some((x) => x.wish === "language"))
      reasons.push(speaks(s.c, "English") ? `Speaks English (you asked for ${intake.language})` : `Does not speak ${intake.language}`);
    if (s.missed.some((x) => x.wish === "gender_preference"))
      reasons.push(`${GENDER_LABEL[s.c.gender] ?? s.c.gender} clinician (you asked for ${GENDER_WORD[intake.gender_preference ?? ""] ?? intake.gender_preference})`);
    if (s.matchedNeeds.length > 0) reasons.push(`Treats ${joinWords(s.matchedNeeds.map((n) => NEED_PHRASE(n, settings)))}`);
    // What the patient asked for and this clinician lacks is said too, so no card is silent about a miss.
    const missedNeeds = (intake.clinical_needs ?? []).filter((n) => !s.matchedNeeds.includes(n));
    if (missedNeeds.length > 0) reasons.push(`Not a specialist in ${joinWords(missedNeeds.map((n) => NEED_PHRASE(n, settings)))}`);
    if (s.matchedSlots.length > 0)
      reasons.push(`Offers ${joinWords(s.matchedSlots.map((x) => settings.time_slots[x].label.toLowerCase()))}`);
    const missedSlots = (intake.preferred_time_slots ?? []).filter((x) => !s.matchedSlots.includes(x));
    if (missedSlots.length > 0)
      reasons.push(`Does not offer ${joinWords(missedSlots.map((x) => settings.time_slots[x].label.toLowerCase()))}`);

    const overlap: string[] = [`state: ${stateCode}`];
    if (s.c.languages.some((l) => sameName(l, intake.language))) overlap.push(`language: ${intake.language}`);
    if (intake.gender_preference !== "no_preference" && s.c.gender === intake.gender_preference)
      overlap.push(`gender: ${intake.gender_preference}`);
    if (s.inNetwork) overlap.push(`insurance: ${intake.insurance_provider}`);
    overlap.push(`appointment_type: ${intake.appointment_type}`);
    for (const n of s.matchedNeeds) overlap.push(`clinical_need: ${n}`);
    for (const t of s.matchedSlots) overlap.push(`time_slot: ${t}`);
    if (available) overlap.push("availability: within 72 hours");

    const m: ClinicianMatch = {
      clinician_id: s.c.id,
      full_name: s.c.full_name,
      credential: s.c.credential,
      role: s.c.role,
      matching_score: roundScore(s.finalC / 100),
      explanation: reasons.join(" · "),
      availability: available,
      next_available: opening.toISOString(),
      next_available_local: local,
      overlapping_attributes: overlap,
    };
    if (ctx.includeBreakdown) {
      const r = (x: number) => Math.round(x * 100) / 100;
      m.score_breakdown = {
        availability: s.partsC.availability / 100,
        insurance: s.partsC.insurance / 100,
        clinical_needs: s.partsC.clinical_needs / 100,
        time_slots: s.partsC.time_slots / 100,
        load: s.partsC.load / 100,
        load_ratio: r(s.loadRatio),
        availability_tier: s.tierLabel,
        wish_penalty: s.penaltyC / 100,
        wishes_not_met: s.missed,
      };
    }
    return m;
  });

  return { ...base, status: "ok", relaxed, results };
}

/** GET /match/explain: one plain-language sentence about the top match, built from templates (no AI model). */
export function explainTopMatch(res: MatchResponse, settings: Settings): string {
  if (res.status !== "ok" || res.results.length === 0) return res.message ?? "No match was found.";
  const top = res.results[0];
  const parts = top.explanation.split(" · ").map((p) => p.charAt(0).toLowerCase() + p.slice(1));
  const relaxedNote = res.relaxed.length > 0 ? ` Note: ${res.relaxed.map((r) => r.message).join(" ")}` : "";
  return `${top.full_name}, ${top.credential} is your best match (score ${top.matching_score} of 100): ${joinWords(parts)}.${relaxedNote}`;
}

export const _test = { score, availabilityTier, isSelfPay };

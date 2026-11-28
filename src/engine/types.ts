// Shared contract for the matching engine, the API (functions/) and the web app (web/).
// Field names follow the challenge brief: state, language, gender_preference, insurance_provider,
// appointment_type, clinical_needs, preferred_time_slots, urgency_level.

export type AppointmentType = "therapy" | "medication";
export type Urgency = "immediate" | "flexible";
export type TimeSlot = "mornings" | "afternoons" | "evenings" | "weekends";
export type Gender = "female" | "male" | "non_binary";
export type GenderPreference = Gender | "no_preference";
/** A patient wish kept unless nothing fits; relaxed in settings.relax_order. */
export type Wish = "gender_preference" | "language";
export type Role =
  | "therapist"
  | "psychologist"
  | "psychiatrist"
  | "psychiatric_nurse_practitioner"
  | "physician_assistant";

/** Patient intake, as submitted by the intake form or any API client. */
export interface PatientIntake {
  state: string; // two-letter code ("FL") or full name ("Florida"), case-insensitive
  language: string; // preferred spoken language, e.g. "Spanish"
  gender_preference?: GenderPreference; // optional, default "no_preference"
  insurance_provider: string; // insurer name or "Self-pay"
  appointment_type: AppointmentType;
  clinical_needs?: string[]; // keys from settings.clinical_needs; ignored for medication
  preferred_time_slots?: TimeSlot[];
  urgency_level: Urgency;
  /** Re-matching: clinicians the patient should not be matched to again (e.g. the one they are leaving). */
  exclude_clinician_ids?: string[];
}

/** Clinician record, as it would come from the provider directory / data lake. */
export interface Clinician {
  id: string;
  full_name: string;
  credential: string; // LMHC, LCSW, PMHNP, MD ...
  role: Role;
  gender: Gender;
  languages: string[];
  licensed_states: string[]; // two-letter codes
  insurance_accepted: string[];
  specialties: string[]; // keys from settings.clinical_needs
  time_slots: TimeSlot[];
  /** Mock scheduling: minutes from "now" to this clinician's next open slot. */
  next_opening_offset_minutes: number;
  weekly_capacity_hours: number;
  booked_hours_this_week: number;
  accepting_new_patients: boolean;
  /** Future clinical-compatibility attributes (not scored in v1). */
  trauma_informed?: boolean;
  lgbtq_affirming?: boolean;
}

export interface ScoreComponents {
  availability: number; // weighted points
  insurance: number;
  clinical_needs: number;
  time_slots: number;
  load: number;
}

export interface ClinicianMatch {
  clinician_id: string;
  full_name: string;
  credential: string;
  role: Role;
  /** 0-100, rounded half up. */
  matching_score: number;
  /** Patient-facing explanation, e.g. "Licensed in Florida · In network with Aetna · Available within the hour". */
  explanation: string;
  /** True when the next opening is within settings.available_within_minutes (72 h). */
  availability: boolean;
  next_available: string; // ISO 8601 (UTC)
  next_available_local: string; // "Within the hour", "Today", "Tomorrow" or "Mon, Nov 30", in the patient's state time zone
  overlapping_attributes: string[];
  /** Backend-only detail; returned only in the care-team view (reviewer key). */
  score_breakdown?: ScoreComponents & {
    load_ratio: number;
    availability_tier: string;
    /** Points taken off (a share of the score) for wishes that had to be dropped and this clinician misses (0 when none). */
    wish_penalty: number;
    wishes_not_met: { wish: Wish; share: number; points: number }[];
  };
}

export interface RelaxedWish {
  wish: Wish;
  message: string;
}

export interface MatchResponse {
  match_id: string;
  rules_version: string;
  status: "ok" | "no_match";
  state: string; // normalized two-letter code
  message?: string; // e.g. "No LunaJoy clinician is licensed in Ohio yet. Our care team can follow up."
  relaxed: RelaxedWish[];
  notes: string[]; // e.g. "Clinical needs are not used for medication appointments."
  results: ClinicianMatch[];
}

export interface ValidationError {
  error: string;
  field: string;
}

export interface Settings {
  rules_version: string;
  weights: Record<AppointmentType, Record<Urgency, Record<keyof ScoreComponents, number>>>;
  availability_tiers: { within_minutes: number; points: number; label: string }[];
  available_within_minutes: number;
  relax_order: Wish[];
  /** Share of the score taken off a card for a relaxed wish the clinician misses (0.2 = a fifth). */
  wish_penalty_share: Record<Wish, number>;
  load: { session_hours: number; assignment_window_days: number };
  score_rounding: "half_up";
  max_results: number;
  overrides: { paused_clinician_ids: string[]; note?: string };
  roles_by_appointment_type: Record<AppointmentType, Role[]>;
  time_slots: Record<TimeSlot, { label: string; hours: string }>;
  states: Record<string, { name: string; time_zone: string }>;
  all_states: Record<string, string>;
  clinical_needs: Record<string, string>;
  supported_languages: string[];
  state_aliases: Record<string, string>;
}

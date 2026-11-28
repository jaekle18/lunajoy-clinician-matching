// The clinician directory and the settings. Today: mock JSON bundled with the app.
// In production this module is the seam to the real-time source (provider directory / data lake);
// see docs/architecture.md, "Data sources".
import cliniciansJson from "../../data/clinicians.json";
import settingsJson from "../../data/settings.json";
import type { Clinician, Settings } from "../engine/types";
import type { Env } from "./http";

export const clinicians = cliniciansJson as Clinician[];
export const settings = settingsJson as unknown as Settings;

/**
 * How long a booking counts toward a clinician's load and openings: settings.load.assignment_window_days (7 days),
 * unless the deployment sets BOOKING_WINDOW_HOURS. The live demo sets 1, so one reviewer's booking cannot change the
 * numbers the next reviewer sees for a week. A missing or invalid value keeps the 7 days.
 */
export function bookingWindowHours(env: Env): number {
  const h = Number(env.BOOKING_WINDOW_HOURS);
  return Number.isFinite(h) && h > 0 && h <= 24 * settings.load.assignment_window_days ? h : 24 * settings.load.assignment_window_days;
}

export function bookingWindowStart(env: Env, now: Date): string {
  return new Date(now.getTime() - bookingWindowHours(env) * 3600 * 1000).toISOString();
}

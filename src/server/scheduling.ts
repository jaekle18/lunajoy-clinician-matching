// Scheduling integration (bonus item): a mock of an external scheduling API.
// A real integration (the EHR's scheduler) would implement the same interface over HTTP.
import { effectiveOffset } from "../engine/match";
import { nextOpening } from "../engine/time";
import type { Clinician, Settings } from "../engine/types";

export interface Booking {
  booked: true;
  clinician_id: string;
  slot: string; // ISO 8601
  mock: true;
}

export interface SchedulingProvider {
  /** The next free opening, given the patients already assigned to this clinician. */
  nextOpening(c: Clinician, assigned: number, now: Date, settings: Settings): Date;
  book(c: Clinician, assigned: number, now: Date, settings: Settings): Promise<Booking>;
}

export const mockScheduler: SchedulingProvider = {
  nextOpening: (c, assigned, now, settings) => nextOpening(now, effectiveOffset(c, assigned, settings)),
  async book(c, assigned, now, settings) {
    const slot = nextOpening(now, effectiveOffset(c, assigned, settings));
    return { booked: true, clinician_id: c.id, slot: slot.toISOString(), mock: true };
  },
};

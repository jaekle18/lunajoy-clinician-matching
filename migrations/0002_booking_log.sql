-- Audit of every booking: which clinician a patient chose, from which match. Append-only and never cleared
-- (the demo's "Reset bookings" clears only the assignments that feed load balancing).
CREATE TABLE IF NOT EXISTS booking_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,              -- ISO 8601, UTC
  match_id TEXT,                 -- the match the booking came from; null for an API booking sent without one
  clinician_id TEXT NOT NULL,
  slot TEXT NOT NULL             -- the booked opening, ISO 8601
);
CREATE INDEX IF NOT EXISTS idx_booking_log_match ON booking_log(match_id);

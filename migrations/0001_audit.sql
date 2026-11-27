-- Audit log of every match request (no names, no contact details, no free text).
CREATE TABLE IF NOT EXISTS match_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,              -- ISO 8601, UTC
  rules_version TEXT NOT NULL,   -- e.g. "weights-v1"
  status TEXT NOT NULL,          -- "ok" | "no_match" | "invalid"
  request_json TEXT NOT NULL,    -- the structured intake only
  result_json TEXT NOT NULL,     -- ranked clinician ids with scores
  relaxed_json TEXT NOT NULL     -- which wishes were relaxed, in order
);
CREATE INDEX IF NOT EXISTS idx_match_log_at ON match_log(at);

-- Patients assigned to clinicians through the (mock) booking step; feeds load balancing.
CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  clinician_id TEXT NOT NULL,
  at TEXT NOT NULL,              -- ISO 8601, UTC
  slot TEXT NOT NULL             -- the booked opening, ISO 8601
);
CREATE INDEX IF NOT EXISTS idx_assignments_clinician_at ON assignments(clinician_id, at);

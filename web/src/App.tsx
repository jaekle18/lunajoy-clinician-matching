import { useEffect, useMemo, useRef, useState } from "react";
import type { ClinicianMatch, MatchResponse, ValidationError } from "../../src/engine/types";
import { getAudit, getMeta, postBook, postMatch, resetBookings, type AuditRow, type Meta } from "./api";

type Form = {
  state: string;
  language: string;
  gender_preference: string;
  insurance_provider: string;
  appointment_type: "therapy" | "medication";
  clinical_needs: string[];
  preferred_time_slots: string[];
  urgency_level: "immediate" | "flexible";
};

const EMPTY: Form = {
  state: "FL",
  language: "English",
  gender_preference: "no_preference",
  insurance_provider: "Aetna",
  appointment_type: "therapy",
  clinical_needs: [],
  preferred_time_slots: [],
  urgency_level: "flexible",
};

const EXAMPLES: { label: string; form: Form }[] = [
  {
    label: "Florida · Spanish · perinatal · urgent",
    form: { state: "FL", language: "Spanish", gender_preference: "female", insurance_provider: "Aetna", appointment_type: "therapy", clinical_needs: ["anxiety", "perinatal"], preferred_time_slots: ["mornings"], urgency_level: "immediate" },
  },
  {
    label: "Georgia · medication · Medicaid",
    form: { state: "GA", language: "English", gender_preference: "no_preference", insurance_provider: "Medicaid", appointment_type: "medication", clinical_needs: [], preferred_time_slots: ["evenings"], urgency_level: "flexible" },
  },
  {
    label: "Georgia · Portuguese",
    form: { state: "GA", language: "Portuguese", gender_preference: "no_preference", insurance_provider: "Aetna", appointment_type: "therapy", clinical_needs: ["postpartum"], preferred_time_slots: ["afternoons"], urgency_level: "flexible" },
  },
  {
    label: "Ohio",
    // The README's example 3: the first patient, living in Ohio. Only the state differs from the Florida example.
    form: { state: "OH", language: "Spanish", gender_preference: "female", insurance_provider: "Aetna", appointment_type: "therapy", clinical_needs: ["anxiety", "perinatal"], preferred_time_slots: ["mornings"], urgency_level: "immediate" },
  },
];

const ROLE_LABEL: Record<string, string> = {
  therapist: "Therapist",
  psychologist: "Psychologist",
  psychiatrist: "Psychiatrist",
  psychiatric_nurse_practitioner: "Psychiatric nurse practitioner",
  physician_assistant: "Physician assistant",
};

const KEY_STORE = "lj-reviewer-key";
const readKey = () => {
  try {
    return sessionStorage.getItem(KEY_STORE) ?? "";
  } catch {
    return "";
  }
};
const saveKey = (k: string) => {
  try {
    sessionStorage.setItem(KEY_STORE, k);
  } catch {
    /* storage unavailable: the key lives in memory only */
  }
};

function tagLabel(tag: string, meta: Meta | null): string {
  const [k, ...rest] = tag.split(": ");
  const v = rest.join(": ");
  const need = meta?.clinical_needs.find((n) => n.key === v)?.label;
  const slot = meta?.time_slots.find((s) => s.key === v)?.label;
  const state = meta?.states.find((s) => s.code === v)?.name;
  switch (k) {
    case "state": return `Licensed in ${state ?? v}`;
    case "language": return `Speaks ${v}`;
    case "gender": return v === "non_binary" ? "Non-binary clinician" : `${v.charAt(0).toUpperCase()}${v.slice(1)} clinician`;
    case "insurance": return `In network: ${v}`;
    case "appointment_type": return v === "medication" ? "Medication management" : "Therapy";
    case "clinical_need": return need ?? v;
    case "time_slot": return slot ?? v;
    case "availability": return "Open within 72 hours";
    default: return tag;
  }
}

function Chips(props: { options: { key: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; name: string }) {
  return (
    <div className="chips" role="group" aria-label={props.name}>
      {props.options.map((o) => {
        const on = props.value.includes(o.key);
        return (
          <button
            type="button"
            key={o.key}
            className={on ? "chip on" : "chip"}
            aria-pressed={on}
            onClick={() => props.onChange(on ? props.value.filter((x) => x !== o.key) : [...props.value, o.key])}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Segmented<T extends string>(props: { options: { key: T; label: string }[]; value: T; onChange: (v: T) => void; name: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.name}>
      {props.options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={props.value === o.key}
          key={o.key}
          className={props.value === o.key ? "seg on" : "seg"}
          onClick={() => props.onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const PARTS: { key: "availability" | "insurance" | "clinical_needs" | "time_slots" | "load"; label: string }[] = [
  { key: "availability", label: "Availability" },
  { key: "insurance", label: "Insurance" },
  { key: "clinical_needs", label: "Clinical needs" },
  { key: "time_slots", label: "Time slots" },
  { key: "load", label: "Load balance" },
];

function Card(props: { m: ClinicianMatch; rank: number; meta: Meta | null; careTeam: boolean; medication: boolean; matchId?: string; onBooked: () => void }) {
  const { m } = props;
  const [booking, setBooking] = useState<string>("");
  async function book() {
    setBooking("…");
    try {
      const r = await postBook(m.clinician_id, props.matchId);
      if (r.ok && r.body.slot) {
        const h = props.meta?.booking_window_hours ?? 168;
        const lasts = h < 24 ? `${h} hour${h === 1 ? "" : "s"}` : `${Math.round(h / 24)} days`;
        setBooking(`Booked (mock) · ${m.next_available_local} · counts toward this clinician's load for ${lasts}`);
        props.onBooked();
      } else setBooking(r.body.error ?? "Booking failed");
    } catch {
      setBooking("Booking failed");
    }
  }
  return (
    <article className="card">
      <div className="card-head">
        <div className="rank">{props.rank}</div>
        <div className="who">
          <h3>
            {m.full_name}, {m.credential}
          </h3>
          <div className="role">{ROLE_LABEL[m.role] ?? m.role}</div>
        </div>
        <div className="score" aria-label={`Matching score ${m.matching_score} of 100`}>
          <span className="num">{m.matching_score}</span>
          <span className="of">/100</span>
        </div>
      </div>
      <div className="bar"><span style={{ width: `${m.matching_score}%` }} /></div>
      <p className="why">{m.explanation}</p>
      <div className="row">
        <span className={m.availability ? "badge ok" : "badge"}>{m.availability ? "Available" : "Not available within 72 hours"}</span>
        <span className="next">{m.next_available_local}</span>
      </div>
      <div className="tags">
        {m.overlapping_attributes.map((t) => (
          <span className="tag" key={t}>{tagLabel(t, props.meta)}</span>
        ))}
      </div>
      {props.careTeam && m.score_breakdown && (
        <div className="breakdown">
          {PARTS.filter((p) => !(props.medication && p.key === "clinical_needs")).map((p) => (
            <div className="part" key={p.key}>
              <span className="plabel">{p.label}</span>
              <span className="pbar"><span style={{ width: `${Math.min(100, (m.score_breakdown![p.key] / 50) * 100)}%` }} /></span>
              <span className="pval">{m.score_breakdown![p.key]}</span>
            </div>
          ))}
          {(m.score_breakdown.wishes_not_met ?? []).map((x) => (
            <div className="part meta-line minus" key={x.wish}>
              <span className="plabel">{x.wish === "language" ? "Language not met" : "Gender not met"}</span>
              <span className="pval wide">−{x.points} ({Math.round(x.share * 100)}% of the score)</span>
            </div>
          ))}
          <div className="part meta-line">
            <span className="plabel">Week booked</span>
            <span className="pval wide">{Math.round(m.score_breakdown.load_ratio * 100)}% · {m.score_breakdown.availability_tier}</span>
          </div>
        </div>
      )}
      <div className="actions">
        <button type="button" className="book" onClick={book} disabled={booking !== "" && booking !== "Booking failed"}>
          Book
        </button>
        {booking && <span className="booked">{booking}</span>}
      </div>
    </article>
  );
}

function AuditPanel(props: { rows: AuditRow[]; total: number; meta: Meta | null }) {
  return (
    <section className="audit">
      <h2>Audit log <span className="muted">· {props.total} matches logged</span></h2>
      <table>
        <thead>
          <tr><th>Match</th><th>Time (UTC)</th><th>Status</th><th>Request</th><th>Top result</th><th>Booked</th><th>Relaxed</th></tr>
        </thead>
        <tbody>
          {props.rows.map((r) => (
            <tr key={r.id}>
              <td>{r.id}</td>
              <td>{r.at.replace("T", " ").slice(0, 19)}</td>
              <td>{r.status}</td>
              <td>{[r.request.state, r.request.appointment_type, r.request.insurance_provider, r.request.urgency_level].filter(Boolean).join(" · ")}</td>
              <td>{r.result[0] ? `${r.result[0].clinician_id} (${r.result[0].score})` : "–"}</td>
              <td>{(r.booked ?? []).map((b) => b.clinician_id).join(", ") || "–"}</td>
              <td>{r.relaxed.join(", ") || "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default function App() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [res, setRes] = useState<MatchResponse | null>(null);
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [careTeam, setCareTeam] = useState(false);
  const [key, setKey] = useState<string>(readKey());
  const [keyState, setKeyState] = useState<"" | "ok" | "bad">("");
  const [audit, setAudit] = useState<{ rows: AuditRow[]; total: number } | null>(null);
  const [resetNote, setResetNote] = useState<string>("");
  const lastSubmitted = useRef<string>("");
  const latest = useRef(0);
  const resultsRef = useRef<HTMLElement>(null);
  const scrollToResults = useRef(false);

  useEffect(() => {
    getMeta().then((r) => setMeta(r.body)).catch(() => setError("Could not load the form lists."));
  }, []);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  // Once a list is on screen, it follows the form: any change re-runs the match (after a short pause).
  useEffect(() => {
    if (!res || JSON.stringify(form) === lastSubmitted.current) return;
    const t = setTimeout(() => submit(form), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form]);

  // On a phone the clinicians sit below the whole form: after a search the patient asked for (an example or the
  // button), bring them into view once the answer is in. On a laptop they sit beside the form, and nothing moves.
  useEffect(() => {
    if (busy || !scrollToResults.current) return;
    scrollToResults.current = false;
    if (window.matchMedia("(max-width: 860px)").matches) resultsRef.current?.scrollIntoView({ block: "start" });
  }, [busy]);

  async function refreshAudit(k = key) {
    if (!k) return;
    try {
      const r = await getAudit(k);
      if (r.ok) {
        setAudit({ rows: r.body.rows, total: r.body.total });
        setKeyState("ok");
      } else {
        setAudit(null);
        setKeyState("bad");
      }
    } catch {
      setError("The audit log did not load. Please try again.");
    }
  }

  async function submit(f: Form = form) {
    // Only the newest request may fill the screen: a slower, older answer is dropped when it arrives.
    const mine = ++latest.current;
    lastSubmitted.current = JSON.stringify(f);
    setBusy(true);
    setError("");
    try {
      const body = { ...f, clinical_needs: f.appointment_type === "medication" ? [] : f.clinical_needs };
      const r = await postMatch(body, careTeam ? key : undefined);
      if (mine !== latest.current) return;
      if (!r.ok) {
        const e = r.body as ValidationError;
        setError(`${e.error}`);
        setRes(null);
      } else setRes(r.body as MatchResponse);
      if (careTeam) await refreshAudit();
    } catch {
      if (mine === latest.current) setError("The matching service did not answer. Please try again.");
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  }

  const needs = useMemo(() => meta?.clinical_needs ?? [], [meta]);
  const slots = useMemo(() => (meta?.time_slots ?? []).map((s) => ({ key: s.key, label: s.label })), [meta]);

  return (
    <div className="page">
      <div className="safety">Hiring-test prototype with invented clinicians. Not a LunaJoy service. In crisis, call or text 988.</div>
      <div className="reviewer-strip" role="group" aria-label="For reviewers: example patients">
        <span className="reviewer-label">For reviewers: try an example patient</span>
        {EXAMPLES.map((x) => (
          <button type="button" key={x.label} className="example" onClick={() => { scrollToResults.current = true; setForm(x.form); submit(x.form); }}>
            {x.label}
          </button>
        ))}
      </div>
      <header className="top">
        <div>
          <h1>Find your clinician</h1>
          <div className="sub">
            Smart clinician matching
            {careTeam && keyState === "ok" && meta ? ` · rules ${meta.rules_version}` : ""}
          </div>
        </div>
        <label className="toggle">
          <input type="checkbox" aria-label="Care team view" checked={careTeam} onChange={(e) => { setCareTeam(e.target.checked); if (e.target.checked) refreshAudit(); }} />
          Care team view
        </label>
      </header>

      {careTeam && (
        <div className="keybar">
          <label>
            Reviewer key
            <input
              type="password"
              aria-label="Reviewer key"
              value={key}
              autoComplete="off"
              onChange={(e) => { setKey(e.target.value); saveKey(e.target.value); setKeyState(""); }}
              onKeyDown={(e) => { if (e.key === "Enter") refreshAudit(); }}
            />
          </label>
          <button type="button" onClick={() => { refreshAudit(); if (res) submit(); }}>Open</button>
          {keyState === "bad" && <span className="warn">Key not accepted</span>}
          {keyState === "ok" && <span className="good">Care team view on</span>}
          {keyState === "ok" && (
            <button
              type="button"
              className="ghost"
              onClick={async () => {
                try {
                  const r = await resetBookings(key);
                  setResetNote(r.ok ? `Bookings reset (${r.body.bookings_removed ?? 0} removed)` : "Reset failed");
                } catch {
                  setResetNote("Reset failed");
                  return;
                }
                if (res) await submit();
                else await refreshAudit();
              }}
            >
              Reset bookings
            </button>
          )}
          {resetNote && <span className="good">{resetNote}</span>}
        </div>
      )}

      <main className="grid">
        <form className="intake" onSubmit={(e) => { e.preventDefault(); scrollToResults.current = true; submit(); }}>
          <label>State
            <select value={form.state} onChange={(e) => set("state", e.target.value)}>
              {(meta?.states ?? []).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </select>
          </label>

          <label>Language
            <select value={form.language} onChange={(e) => set("language", e.target.value)}>
              {[...new Set([...(meta?.languages ?? []), form.language])].map((l) => <option key={l}>{l}</option>)}
            </select>
          </label>

          <div className="field">
            <span className="flabel">Clinician gender</span>
            <Segmented
              name="Clinician gender"
              value={form.gender_preference}
              onChange={(v) => set("gender_preference", v)}
              options={[
                { key: "no_preference", label: "No preference" },
                { key: "female", label: "Female" },
                { key: "male", label: "Male" },
                { key: "non_binary", label: "Non-binary" },
              ]}
            />
          </div>

          <label>Insurance
            <select value={form.insurance_provider} onChange={(e) => set("insurance_provider", e.target.value)}>
              {(meta?.insurers ?? []).map((i) => <option key={i}>{i}</option>)}
            </select>
          </label>

          <div className="field">
            <span className="flabel">Appointment type</span>
            <Segmented
              name="Appointment type"
              value={form.appointment_type}
              onChange={(v) => {
                const next = { ...form, appointment_type: v };
                setForm(next);
                if (res) submit(next);
              }}
              options={[{ key: "therapy", label: "Therapy" }, { key: "medication", label: "Medication" }]}
            />
          </div>

          {form.appointment_type === "therapy" && (
            <div className="field">
              <span className="flabel">Clinical needs</span>
              <Chips name="Clinical needs" options={needs} value={form.clinical_needs} onChange={(v) => set("clinical_needs", v)} />
            </div>
          )}

          <div className="field">
            <span className="flabel">Preferred times</span>
            <Chips name="Preferred times" options={slots} value={form.preferred_time_slots} onChange={(v) => set("preferred_time_slots", v)} />
          </div>

          <div className="field">
            <span className="flabel">Urgency</span>
            <Segmented
              name="Urgency"
              value={form.urgency_level}
              onChange={(v) => set("urgency_level", v)}
              options={[{ key: "immediate", label: "Immediate" }, { key: "flexible", label: "Flexible" }]}
            />
          </div>

          <button className="primary" type="submit" disabled={busy}>{busy ? "Matching…" : "Find my matches"}</button>
        </form>

        <section className="results" aria-live="polite" ref={resultsRef}>
          {error && <div className="notice warn">{error}</div>}
          {res && res.status === "no_match" && <div className="notice">{res.message}</div>}
          {res && res.relaxed.map((r) => <div className="notice" key={r.wish}>{r.message}</div>)}
          {res && res.notes.map((n) => <div className="notice soft" key={n}>{n}</div>)}
          {res && res.results.map((m, i) => (
            <Card key={m.clinician_id} m={m} rank={i + 1} meta={meta} matchId={res.match_id} careTeam={careTeam && keyState === "ok"} medication={m.role !== "therapist" && m.role !== "psychologist"} onBooked={() => careTeam && refreshAudit()} />
          ))}
          {careTeam && keyState === "ok" && audit && <AuditPanel rows={audit.rows} total={audit.total} meta={meta} />}
        </section>
      </main>
      {res?.match_id && <footer className="foot">Match reference: {res.match_id}</footer>}
    </div>
  );
}

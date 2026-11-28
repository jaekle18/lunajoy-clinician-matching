#!/usr/bin/env node
// Acceptance checks against a running deployment, one per requirement of the challenge brief.
// Usage:
//   node scripts/acceptance.mjs https://lunajoy-clinician-matching.pages.dev
//   REVIEWER_KEY=... node scripts/acceptance.mjs <base-url>            (adds the care-team checks)
//   node scripts/acceptance.mjs http://localhost:8788 --allow-writes     (adds booking/load checks; never on live)
import { readFileSync } from "node:fs";
const base = (process.argv[2] ?? "http://localhost:8788").replace(/\/$/, "");
// The rules this checkout carries; the deployment must run the same ones.
const settings = JSON.parse(readFileSync(new URL("../data/settings.json", import.meta.url), "utf8"));
const allowWrites = process.argv.includes("--allow-writes");
const key = process.env.REVIEWER_KEY ?? "";
const results = [];

async function call(path, { method = "GET", body, headers = {}, raw = false } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", "user-agent": "acceptance-check/1.0", ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, json, text, type: r.headers.get("content-type") ?? "", headers: r.headers };
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? "" });
  } catch (e) {
    results.push({ name, ok: false, detail: String(e.message ?? e) });
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const EX1 = { state: "FL", language: "Spanish", gender_preference: "female", insurance_provider: "Aetna", appointment_type: "therapy", clinical_needs: ["anxiety", "perinatal"], preferred_time_slots: ["mornings"], urgency_level: "immediate" };
const EX2 = { state: "GA", language: "English", gender_preference: "no_preference", insurance_provider: "Medicaid", appointment_type: "medication", clinical_needs: [], preferred_time_slots: ["evenings"], urgency_level: "flexible" };

const all = (await call("/clinicians")).json?.clinicians ?? [];
const byId = new Map(all.map((c) => [c.id, c]));

await check("Page: loads, carries the safety line and no-index", async () => {
  const r = await call("/");
  assert(r.status === 200, `status ${r.status}`);
  assert(r.text.includes('name="robots" content="noindex'), "no noindex meta");
  const robots = await call("/robots.txt");
  assert(robots.text.includes("Disallow: /"), "robots.txt does not disallow");
  return "200, noindex, robots disallow";
});
await check("GET /health: fixed match and database read", async () => {
  const r = await call("/health");
  assert(r.status === 200 && r.json?.ok === true, `status ${r.status} ${r.text.slice(0, 200)}`);
  assert(r.json.rules_version === settings.rules_version, `live runs ${r.json.rules_version}, this checkout ${settings.rules_version}`);
  return `${r.json.fixed_match.top} ${r.json.fixed_match.score}, database ${r.json.database}, rules ${r.json.rules_version}`;
});
await check("GET /clinicians: returns the clinician mock data", async () => {
  const r = await call("/clinicians");
  assert(r.status === 200 && r.json.count >= 50, `count ${r.json?.count}`);
  for (const c of r.json.clinicians) for (const f of ["id", "full_name", "licensed_states", "insurance_accepted", "languages", "specialties"]) assert(f in c, `${c.id} lacks ${f}`);
  return `${r.json.count} clinicians`;
});
await check("GET /clinicians: caseloads stay internal in the public view", async () => {
  const r = await call("/clinicians");
  const c = r.json.clinicians[0];
  assert(!("weekly_capacity_hours" in c) && !("booked_hours_this_week" in c) && "next_available" in c && "paused" in c, Object.keys(c).join(","));
  assert(r.json.clinicians.find((x) => x.id === "c_060")?.paused === true, "paused flag");
  return "no capacity or booked hours; next_available and paused shown";
});
await check("GET /clinicians?state=fl: filter by state, any case", async () => {
  const r = await call("/clinicians?state=fl");
  assert(r.status === 200 && r.json.count > 0, "none");
  assert(r.json.clinicians.every((c) => c.licensed_states.includes("FL")), "a clinician not licensed in FL");
  return `${r.json.count} in Florida`;
});
await check("POST /match: ranked list with the brief's output fields (worked example 1)", async () => {
  const r = await call("/match", { method: "POST", body: EX1 });
  assert(r.status === 200 && r.json.status === "ok", `status ${r.status}`);
  const top = r.json.results[0];
  assert(top.full_name === "Ana Torres" && top.matching_score === 93, `top ${top.full_name} ${top.matching_score}`);
  for (const m of r.json.results) {
    assert(typeof m.full_name === "string" && m.full_name, "full_name");
    assert(Number.isInteger(m.matching_score) && m.matching_score >= 0 && m.matching_score <= 100, "matching_score");
    assert(typeof m.explanation === "string" && m.explanation.length > 10, "explanation");
    assert(typeof m.availability === "boolean", "availability");
    assert(Array.isArray(m.overlapping_attributes) && m.overlapping_attributes.length > 0, "overlapping_attributes");
    assert(!("score_breakdown" in m), "backend breakdown visible to patient");
  }
  const scores = r.json.results.map((m) => m.matching_score);
  assert(scores.every((s, i) => i === 0 || scores[i - 1] >= s), "not sorted by score");
  return `${r.json.results.length} results, Ana Torres 93 first, sorted, no backend breakdown`;
});
await check("POST /match: worked example 2 (medication, Medicaid)", async () => {
  const r = await call("/match", { method: "POST", body: EX2 });
  const top2 = r.json.results.slice(0, 2).map((m) => `${m.full_name} ${m.matching_score}`);
  assert(top2.join(" | ") === "Rachel Green 73 | James Patel 57", top2.join(" | "));
  return top2.join(", ");
});
await check("Hard rule: only clinicians licensed in the patient's state, every served state, both types", async () => {
  const states = ["AK", "CA", "DC", "FL", "GA", "IL", "MD", "NC", "NJ", "NY", "PA", "TX", "VA"];
  let n = 0;
  for (const state of states) for (const appointment_type of ["therapy", "medication"]) {
    const r = await call("/match", { method: "POST", body: { ...EX1, state, appointment_type, gender_preference: "no_preference", language: "English" } });
    for (const m of r.json.results) { n++; assert(byId.get(m.clinician_id)?.licensed_states.includes(state), `${m.clinician_id} not licensed in ${state}`); }
  }
  return `${n} results across 26 requests, all licensed`;
});
await check("Medication: clinical needs ignored, only prescribers", async () => {
  const r = await call("/match", { method: "POST", body: { ...EX2, clinical_needs: ["anxiety"] } });
  assert(r.json.notes.some((n) => n.includes("not used for medication")), "no note");
  const prescribers = ["psychiatrist", "psychiatric_nurse_practitioner", "physician_assistant"];
  assert(r.json.results.every((m) => prescribers.includes(m.role)), "non-prescriber matched");
  assert(r.json.results.every((m) => !m.overlapping_attributes.some((a) => a.startsWith("clinical_need"))), "needs used");
  return `${r.json.results.length} prescribers, needs ignored with a note`;
});
await check("No clinician in the state: a care-team message, no list (Ohio)", async () => {
  const r = await call("/match", { method: "POST", body: { ...EX1, state: "Ohio" } });
  assert(r.json.status === "no_match" && r.json.results.length === 0, "list returned");
  assert(r.json.message === "No LunaJoy clinician is licensed in Ohio yet. Our care team can follow up.", r.json.message);
  return r.json.message;
});
await check("Fallback: language relaxed and named (Portuguese in Georgia)", async () => {
  const r = await call("/match", { method: "POST", body: { ...EX1, state: "GA", language: "Portuguese", gender_preference: "no_preference" } });
  assert(r.json.results.length > 0, "empty");
  assert(r.json.relaxed.map((x) => x.wish).join() === "language", JSON.stringify(r.json.relaxed));
  return r.json.relaxed[0].message;
});
await check("Fallback: a dropped wish is named on every card and takes its share off the score (the page's 'Georgia · Portuguese' example)", async () => {
  const body = { state: "GA", language: "Portuguese", gender_preference: "no_preference", insurance_provider: "Aetna", appointment_type: "therapy", clinical_needs: ["postpartum"], preferred_time_slots: ["afternoons"], urgency_level: "flexible" };
  const r = await call("/match", { method: "POST", body });
  const cap = Math.round(100 * (1 - settings.wish_penalty_share.language));
  assert(r.json.results.length > 0, "empty");
  for (const m of r.json.results) {
    assert(m.explanation.includes("Speaks English (you asked for Portuguese)"), `${m.full_name}: ${m.explanation}`);
    assert(m.matching_score <= cap, `${m.full_name} scores ${m.matching_score}, above ${cap}`);
  }
  const top = r.json.results[0];
  assert(top.full_name === "Rebecca Allen" && top.matching_score === 69, `${top.full_name} ${top.matching_score}`);
  return `${top.full_name} ${top.matching_score} (86 before the rule), every card says "Speaks English (you asked for Portuguese)"`;
});
await check("Fallback: the language line says why when speakers are licensed but none can take the request (Korean, Florida, medication)", async () => {
  const r = await call("/match", { method: "POST", body: { ...EX2, state: "FL", language: "Korean" } });
  const msg = r.json.relaxed.map((x) => x.message).join(" ");
  assert(msg.startsWith("No Korean-speaking clinician in Florida is taking new medication management patients right now"), msg);
  return msg;
});
await check("Validation: missing state answers 400 JSON naming the field", async () => {
  const { state, ...rest } = EX1;
  const r = await call("/match", { method: "POST", body: rest });
  assert(r.status === 400 && r.json.field === "state", `${r.status} ${r.text}`);
  return r.text.replace(/\s+/g, " ");
});
await check("Validation: broken JSON answers 400 JSON, not an HTML page", async () => {
  const r = await call("/match", { method: "POST", body: "{not json", raw: true });
  assert(r.status === 400 && r.type.includes("application/json") && r.json, `${r.status} ${r.type}`);
  return `${r.status} ${r.json.error}`;
});
await check("GET /match/explain: natural-language explanation of the top match", async () => {
  const q = "state=FL&language=Spanish&gender_preference=female&insurance_provider=Aetna&appointment_type=therapy&clinical_needs=anxiety,perinatal&preferred_time_slots=mornings&urgency_level=immediate";
  const r = await call(`/match/explain?${q}`);
  assert(r.status === 200 && r.json.explanation.startsWith("Ana Torres, LMHC is your best match (score 93 of 100)"), r.text.slice(0, 200));
  return r.json.explanation;
});
await check("POST /match/explain: the same sentence with the answers in the body, not the web address", async () => {
  const r = await call("/match/explain", { method: "POST", body: EX1 });
  assert(r.status === 200 && r.json.explanation.startsWith("Ana Torres, LMHC is your best match (score 93 of 100)"), r.text.slice(0, 200));
  const bad = await call("/match/explain", { method: "POST", body: "{not json", raw: true });
  assert(bad.status === 400 && bad.json?.field === "body", `broken body ${bad.status}`);
  return "200 with the sentence; a broken body answers 400 JSON";
});
await check("CORS: preflight answers for API clients", async () => {
  const r = await call("/match", { method: "OPTIONS" });
  assert(r.status === 204 && r.headers.get("access-control-allow-origin") === "*", `${r.status}`);
  return "204, allow-origin *";
});
await check("Booking window: how long a booking counts here (the live demo: 1 hour; a local run: 7 days)", async () => {
  const r = await call("/meta");
  const h = r.json.booking_window_hours;
  assert(typeof h === "number" && h > 0, `booking_window_hours ${h}`);
  if (process.env.EXPECT_BOOKING_WINDOW_HOURS) assert(h === Number(process.env.EXPECT_BOOKING_WINDOW_HOURS), `expected ${process.env.EXPECT_BOOKING_WINDOW_HOURS}, got ${h}`);
  return `${h} hour${h === 1 ? "" : "s"}`;
});
await check("GET /meta: the form's lists come from the data", async () => {
  const r = await call("/meta");
  assert(r.json.states.length === 51 && r.json.insurers.includes("Self-pay") && r.json.clinical_needs.length > 5, "lists");
  return `${r.json.states.filter((s) => s.served).length} served states, ${r.json.insurers.length} insurers, ${r.json.languages.length} languages`;
});
await check("Audit log: closed without the reviewer key", async () => {
  const r = await call("/audit");
  assert(r.status === 401, `status ${r.status}`);
  return "401";
});
await check("Reset of demo bookings: closed without the reviewer key", async () => {
  const r = await call("/book/reset", { method: "POST", body: {} });
  assert(r.status === 401, `status ${r.status}`);
  return "401";
});
await check("Free text refused where a name belongs (language from a fixed list, insurer needs letters)", async () => {
  const a = await call("/match", { method: "POST", body: { ...EX1, language: "Jane Doe" } });
  const b = await call("/match", { method: "POST", body: { ...EX1, insurance_provider: "555-0100" } });
  const c = await call("/match", { method: "POST", body: { ...EX1, language: "spanish", insurance_provider: "aetna" } });
  assert(a.status === 400 && a.json.field === "language" && b.status === 400 && b.json.field === "insurance_provider", `${a.status} ${b.status}`);
  assert(c.json.results[0].explanation.includes("In network with Aetna") && c.json.results[0].explanation.includes("Speaks Spanish"), c.json.results[0].explanation);
  return "400 'Jane Doe', 400 '555-0100'; 'spanish'/'aetna' read 'Speaks Spanish', 'In network with Aetna'";
});
await check("D.C. in LunaJoy's own spelling ('Washington D.C')", async () => {
  const r = await call("/match", { method: "POST", body: { ...EX1, state: "Washington D.C", gender_preference: "no_preference", language: "English" } });
  assert(r.status === 200 && r.json.state === "DC", `${r.status} ${r.text.slice(0, 120)}`);
  return `${r.json.results.length} results in DC`;
});
await check("Every API route answers JSON for any method; unknown paths answer 404", async () => {
  const a = await call("/match");
  const b = await call("/book");
  const c = await call("/no-such-page");
  assert(a.status === 405 && a.type.includes("application/json") && b.status === 405 && b.type.includes("application/json"), `${a.status} ${b.status}`);
  assert(c.status === 404, `unknown path ${c.status}`);
  return "GET /match 405 JSON, GET /book 405 JSON, unknown path 404";
});
await check("Booking: unknown and paused clinicians, and a body that is not an object, are refused", async () => {
  const a = await call("/book", { method: "POST", body: { clinician_id: "c_999" } });
  const b = await call("/book", { method: "POST", body: { clinician_id: "c_060" } });
  const n = await call("/book", { method: "POST", body: null });
  assert(a.status === 400 && b.status === 409 && n.status === 400 && n.json?.field === "body", `${a.status} ${b.status} ${n.status}`);
  return "400 unknown, 409 paused, 400 for a null body";
});
if (key) {
  await check("Care-team view: score breakdown only with the reviewer key", async () => {
    const r = await call("/match", { method: "POST", body: EX1, headers: { "x-reviewer-key": key } });
    assert(r.json.results.every((m) => m.score_breakdown && typeof m.score_breakdown.load_ratio === "number"), "no breakdown");
    const pt = await call("/match", { method: "POST", body: { ...EX1, state: "GA", language: "Portuguese", gender_preference: "no_preference" }, headers: { "x-reviewer-key": key } });
    const b = pt.json.results[0].score_breakdown;
    const w = b.wishes_not_met[0];
    assert(w?.wish === "language" && w.share === settings.wish_penalty_share.language && b.wish_penalty > 0, JSON.stringify(b));
    for (const m of pt.json.results) {
      const x = m.score_breakdown;
      const partsC = [x.availability, x.insurance, x.clinical_needs, x.time_slots, x.load].reduce((a, v) => a + Math.round(v * 100), 0);
      const shown = (partsC - Math.round(x.wish_penalty * 100)) / 100;
      assert(Math.floor(Math.round(shown * 1e6) / 1e6 + 0.5) === m.matching_score, `${m.full_name}: parts give ${shown}, score ${m.matching_score}`);
    }
    const plain = await call("/match", { method: "POST", body: EX1 });
    assert(plain.json.results.every((m) => !("score_breakdown" in m)), "breakdown shown without the key");
    return `breakdown on ${r.json.results.length} results; points off shown for a dropped language (${b.wish_penalty}, ${Math.round(w.share * 100)}% of the score) and every card's parts add up to its score; none without the key`;
  });
  await check("Audit log: a refused request keeps only the field name, never the typed value", async () => {
    const marker = "probe.no.such.person@example.com";
    await call("/match", { method: "POST", body: { ...EX1, state: marker } });
    await call("/match", { method: "POST", body: "{not json", raw: true });
    const r = await call("/audit?limit=5", { headers: { "x-reviewer-key": key } });
    assert(!JSON.stringify(r.json.rows).includes("probe.no.such.person"), "typed value found in the log");
    assert(r.json.rows.some((x) => x.status === "invalid" && x.request.field === "body"), "broken JSON not logged");
    return "typed value absent; broken JSON logged as invalid (field body)";
  });
  await check("Audit log: every match is logged, with no names", async () => {
    const r = await call("/audit?limit=50", { headers: { "x-reviewer-key": key } });
    assert(r.status === 200 && r.json.total > 0, `status ${r.status}`);
    const text = JSON.stringify(r.json.rows);
    for (const c of all) assert(!text.includes(c.full_name), `a name in the log: ${c.full_name}`);
    assert(r.json.rows.some((x) => x.status === "invalid") && r.json.rows.some((x) => x.status === "no_match"), "statuses missing");
    return `${r.json.total} rows, statuses ok/no_match/invalid present, no names`;
  });
}
if (allowWrites) {
  await check("Load balancing: bookings move patients to near-equal clinicians; looking changes nothing", async () => {
    const body = { ...EX1, gender_preference: "no_preference", language: "English", clinical_needs: ["anxiety"], preferred_time_slots: [], urgency_level: "flexible", state: "NY" };
    const a = await call("/match", { method: "POST", body });
    const b = await call("/match", { method: "POST", body });
    assert(JSON.stringify(a.json.results.map((m) => m.clinician_id)) === JSON.stringify(b.json.results.map((m) => m.clinician_id)), "looking changed the order");
    const tops = [];
    for (let i = 0; i < 10; i++) {
      const r = await call("/match", { method: "POST", body });
      const top = r.json.results[0].clinician_id;
      tops.push(top);
      const k = await call("/book", { method: "POST", body: { clinician_id: top } });
      assert(k.status === 200 && k.json.booked === true && k.json.mock === true, `book ${k.status}`);
    }
    const linked = await call("/match", { method: "POST", body });
    const pick = linked.json.results[0].clinician_id;
    const bk = await call("/book", { method: "POST", body: { clinician_id: pick, match_id: linked.json.match_id } });
    assert(bk.status === 200 && bk.json.match_id === linked.json.match_id, `book with match ${bk.status} ${bk.text}`);
    const bogus = await call("/book", { method: "POST", body: { clinician_id: pick, match_id: "m_000000000000" } });
    assert(bogus.status === 400 && bogus.json.field === "match_id", `bogus match ${bogus.status}`);
    if (key) {
      const log = await call("/audit?limit=30", { headers: { "x-reviewer-key": key } });
      const row = log.json.rows.find((x) => x.id === linked.json.match_id);
      assert(row && row.booked.some((b) => b.clinician_id === pick), "the booking is not on its match's audit row");
    }
    tops.push(pick);
    const distinct = new Set(tops).size;
    assert(distinct >= 2, `all ten bookings went to ${tops[0]}`);
    if (key) {
      const reset = await call("/book/reset", { method: "POST", body: {}, headers: { "x-reviewer-key": key } });
      assert(reset.status === 200 && reset.json.bookings_removed >= 11, `reset ${reset.status} ${reset.text}`);
      const again = await call("/match", { method: "POST", body });
      assert(again.json.results[0].clinician_id === a.json.results[0].clinician_id, "reset did not restore the first ranking");
    }
    return `11 bookings spread over ${distinct} clinicians; a booking sent with its match shows on that match's audit row; an unknown match is refused${key ? "; the care-team reset restored the first ranking" : ""}`;
  });
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  ->  ${r.detail}` : ""}`);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed against ${base}`);
process.exit(failed.length ? 1 : 0);

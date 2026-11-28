// GET /meta — the lists the intake form offers, read from the data (never typed into the page).
import { knownInsurers, SELF_PAY } from "../src/engine/match";
import { bookingWindowHours, clinicians, settings } from "../src/server/data";
import { json, safely, type Env, methodNotAllowed } from "../src/server/http";

export const onRequestGet: PagesFunction<Env> = ({ env }) =>
  safely(async () => {
    const languages = [...new Set(clinicians.flatMap((c) => c.languages))].sort((a, b) =>
      a === "English" ? -1 : b === "English" ? 1 : a.localeCompare(b),
    );
    return json({
      rules_version: settings.rules_version,
      booking_window_hours: bookingWindowHours(env),
      states: Object.entries(settings.all_states).map(([code, name]) => ({ code, name, served: code in settings.states })),
      languages,
      supported_languages: settings.supported_languages,
      insurers: [...knownInsurers(clinicians), SELF_PAY],
      clinical_needs: Object.entries(settings.clinical_needs).map(([key, label]) => ({ key, label })),
      time_slots: Object.entries(settings.time_slots).map(([key, v]) => ({ key, label: v.label, hours: v.hours })),
    });
  });

// Any other method: a JSON answer, never the web page.
export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();

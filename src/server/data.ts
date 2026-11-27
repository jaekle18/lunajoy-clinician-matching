// The clinician directory and the settings. Today: mock JSON bundled with the app.
// In production this module is the seam to the real-time source (provider directory / data lake);
// see docs/architecture.md, "Data sources".
import cliniciansJson from "../../data/clinicians.json";
import settingsJson from "../../data/settings.json";
import type { Clinician, Settings } from "../engine/types";

export const clinicians = cliniciansJson as Clinician[];
export const settings = settingsJson as unknown as Settings;

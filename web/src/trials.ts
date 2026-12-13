/** ClinicalTrials.gov API v2: fetch recruiting studies and turn them into a small Trial model. */
import { findConditions } from "./parse";
import { CONDITIONS } from "./vocab";
import type { PatientProfile } from "./profile";

export const API_URL = "https://clinicaltrials.gov/api/v2/studies";
export const OPEN_STATUSES = new Set(["RECRUITING", "NOT_YET_RECRUITING", "ENROLLING_BY_INVITATION"]);

export interface Location { facility?: string; city?: string; state?: string; country?: string }

export interface Trial {
  nct_id: string;
  title: string;
  status: string;
  summary: string;
  conditions: string[];
  phases: string[];
  interventions: string[];
  criteria_text: string;
  min_age: number | null;
  max_age: number | null;
  sex: string;
  healthy_volunteers: boolean;
  locations: Location[];
}

const UNIT_IN_YEARS: Record<string, number> = {
  year: 1, month: 1 / 12, week: 1 / 52, day: 1 / 365, hour: 1 / 8760, minute: 1 / 525600,
};

/** "18 Years" -> 18, "6 Months" -> 0.5, missing or "N/A" -> null. */
export function parseAge(value?: string | null): number | null {
  const m = value?.match(/^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)/);
  if (!m) return null;
  const unit = m[2].toLowerCase().replace(/s$/, "");
  return Number(m[1]) * (UNIT_IN_YEARS[unit] ?? 1);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function trialFromApi(study: any): Trial {
  const ps = study?.protocolSection ?? {};
  const elig = ps.eligibilityModule ?? {};
  return {
    nct_id: ps.identificationModule?.nctId ?? "",
    title: ps.identificationModule?.briefTitle ?? "",
    status: ps.statusModule?.overallStatus ?? "UNKNOWN",
    summary: ps.descriptionModule?.briefSummary ?? "",
    conditions: ps.conditionsModule?.conditions ?? [],
    phases: ps.designModule?.phases ?? [],
    interventions: (ps.armsInterventionsModule?.interventions ?? []).map((i: { name?: string }) => i.name ?? ""),
    criteria_text: elig.eligibilityCriteria ?? "",
    min_age: parseAge(elig.minimumAge),
    max_age: parseAge(elig.maximumAge),
    sex: elig.sex ?? "ALL",
    healthy_volunteers: Boolean(elig.healthyVolunteers),
    locations: ps.contactsLocationsModule?.locations ?? [],
  };
}

export function trialUrl(t: Trial): string {
  return `https://clinicaltrials.gov/study/${t.nct_id}`;
}

/** Canonical condition names a trial is about, from its conditions list and title. */
export function trialConditions(t: Trial): string[] {
  return findConditions([...t.conditions, t.title].join(" ; "));
}

/**
 * Does the trial study this condition? Known conditions use the word lists; any other
 * condition passes when every word of it (3+ letters) appears in the trial's conditions or title.
 */
export function studiesCondition(t: Trial, condition: string): boolean {
  if (condition in CONDITIONS) return trialConditions(t).includes(condition);
  const hay = [...t.conditions, t.title].join(" ; ").toLowerCase();
  const words = condition.split(/[\s-]+/).filter((w) => w.length >= 3).map((w) => w.replace(/'s$/, ""));
  return words.length > 0 && words.every((w) => hay.includes(w));
}

const FIELDS = [
  "NCTId", "BriefTitle", "OverallStatus", "BriefSummary", "Condition", "Phase", "InterventionName",
  "InterventionType", "EligibilityCriteria", "HealthyVolunteers", "Sex", "MinimumAge", "MaximumAge",
  "LocationFacility", "LocationCity", "LocationState", "LocationCountry",
].join(",");

export function searchParams(profile: PatientProfile, limit: number): URLSearchParams {
  const params = new URLSearchParams({
    "query.cond": profile.conditions.map((c) => `"${c}"`).join(" OR "),
    "filter.overallStatus": [...OPEN_STATUSES].sort().join(","),
    pageSize: String(limit),
    fields: FIELDS,
    format: "json",
  });
  const place = profile.state ?? profile.country;
  if (place) params.set("query.locn", place);
  return params;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Live search: one request, no API key. Throws on network or HTTP errors. */
export async function searchLive(profile: PatientProfile, limit = 40, fetcher: Fetcher = fetch): Promise<Trial[]> {
  if (!profile.conditions.length) return [];
  const res = await fetcher(`${API_URL}?${searchParams(profile, limit)}`, {
    headers: { "User-Agent": "trial-finder/0.2", Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`ClinicalTrials.gov returned ${res.status}`);
  const body = (await res.json()) as { studies?: unknown[] };
  return (body.studies ?? []).map(trialFromApi);
}

/** Same search over a saved snapshot (tests, eval, and fallback when the live API is down). */
export function searchSnapshot(trials: Trial[], profile: PatientProfile, limit = 40): Trial[] {
  const wanted = new Set(profile.conditions);
  if (!wanted.size) return [];
  return trials
    .filter((t) => OPEN_STATUSES.has(t.status) && [...wanted].some((c) => studiesCondition(t, c)))
    .slice(0, limit);
}

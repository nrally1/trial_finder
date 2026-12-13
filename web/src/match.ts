/**
 * Check one profile against one trial. Each check is pass, fail, unknown or note,
 * with a reason in plain words. A missing fact never rules a trial out, and
 * location is a note, never a failure.
 *   likely   = every eligibility check passed
 *   possible = nothing ruled it out, but something is unknown, or one of the user's
 *              own health details matches a "who can't join" rule (a flag)
 *   unlikely = a stated fact breaks a rule
 */
import { findLines, plainWords, splitCriteria } from "./criteria";
import { healthChecks, type HealthProfile } from "./health";
import type { PatientProfile } from "./profile";
import { OPEN_STATUSES, studiesCondition, trialUrl, type Trial } from "./trials";
import { displayName } from "./vocab";

export type Status = "pass" | "fail" | "unknown" | "note" | "flag";
export type Verdict = "likely" | "possible" | "unlikely";
export interface Check { name: string; status: Status; reason: string }

export interface MatchResult {
  trial: Trial;
  verdict: Verdict;
  checks: Check[];
  flags: number;
  nearby_sites: string[];
  plain_inclusion: string[];
  plain_exclusion: string[];
}

const RANK: Record<Verdict, number> = { likely: 2, possible: 1, unlikely: 0 };
const q = (s: string) => `“${s}”`;
const fmtAge = (v: number) => (v >= 1 ? `${+v.toFixed(2)}` : `${Math.round(v * 12)} months`);
const siteLabel = (l: Trial["locations"][number]) =>
  [l.facility, l.city, l.state, l.country].filter(Boolean).join(", ");

function checkStatus(t: Trial): Check {
  return OPEN_STATUSES.has(t.status)
    ? { name: "Open to new people", status: "pass", reason: "The trial is currently looking for participants." }
    : { name: "Open to new people", status: "fail", reason: `The trial's status is ${t.status.replace(/_/g, " ").toLowerCase()}.` };
}

function checkCondition(p: PatientProfile, t: Trial): Check {
  if (!p.conditions.length) return { name: "Condition", status: "unknown", reason: "We couldn't tell which condition you have." };
  const shared = p.conditions.filter((c) => studiesCondition(t, c)).sort();
  if (shared.length) return { name: "Condition", status: "pass", reason: `The trial studies ${shared.map(displayName).join(", ")}.` };
  return { name: "Condition", status: "unknown", reason: `The trial lists ${t.conditions.slice(0, 3).join(", ")}, which may or may not match yours.` };
}

function checkAge(p: PatientProfile, t: Trial): Check {
  const { min_age: lo, max_age: hi } = t;
  if (lo === null && hi === null) return { name: "Age", status: "pass", reason: "The trial has no age limit." };
  const rule = lo !== null && hi !== null ? `ages ${fmtAge(lo)} to ${fmtAge(hi)}`
    : lo !== null ? `ages ${fmtAge(lo)} and up` : `ages up to ${fmtAge(hi!)}`;
  if (p.age === null) return { name: "Age", status: "unknown", reason: `The trial accepts ${rule}. Add your age to check this.` };
  const out = (lo !== null && p.age < lo) || (hi !== null && p.age > hi);
  return { name: "Age", status: out ? "fail" : "pass", reason: `The trial accepts ${rule}, and you're ${p.age}.` };
}

function checkSex(p: PatientProfile, t: Trial): Check {
  if (!t.sex || t.sex === "ALL") return { name: "Sex", status: "pass", reason: "The trial is open to all sexes." };
  const wanted = t.sex.toLowerCase();
  if (!p.sex) return { name: "Sex", status: "unknown", reason: `The trial is only for ${wanted} participants.` };
  return p.sex === wanted
    ? { name: "Sex", status: "pass", reason: `The trial is for ${wanted} participants.` }
    : { name: "Sex", status: "fail", reason: `The trial is only for ${wanted} participants.` };
}

function checkPregnancy(p: PatientProfile, exclusion: string[]): Check | null {
  const lines = findLines(exclusion, "pregnan");
  if (!lines.length) return null;
  if (p.pregnant) return { name: "Pregnancy", status: "fail", reason: "The trial can't include people who are pregnant: " + q(plainWords(lines[0], 160)) };
  if (p.pregnant === null && p.sex !== "male") return { name: "Pregnancy", status: "note", reason: "People who are pregnant can't take part in this trial." };
  return null;
}

function checkOtherTerms(p: PatientProfile, exclusion: string[]): Check[] {
  const checks: Check[] = [];
  for (const term of p.other_terms) {
    const stem = term.split(" ").pop()!.replace(/s$/, "").slice(0, 6);
    const lines = findLines(exclusion, `\\b${stem}`);
    if (lines.length) {
      checks.push({
        name: `You mentioned ${q(term)}`, status: "unknown",
        reason: `The trial lists this as a possible reason someone can't join: ${q(plainWords(lines[0], 160))} Ask the study team.`,
      });
    }
  }
  return checks;
}

function checkLocation(p: PatientProfile, t: Trial): [string[], Check | null] {
  if (!p.country && !p.state) return [[], null];
  const where = p.state ?? p.country;
  const sites = t.locations.filter((l) => (!p.country || l.country === p.country) && (!p.state || l.state === p.state));
  if (sites.length) return [sites.map(siteLabel), { name: "Location", status: "pass", reason: `It has ${sites.length} site(s) near ${where}.` }];
  if (p.state && p.country) {
    const others = [...new Set(t.locations.filter((l) => l.country === p.country).map((l) => l.state || l.city || ""))]
      .filter(Boolean).sort();
    if (others.length) return [[], { name: "Location", status: "note", reason: `No sites in ${p.state}, but there are sites in ${others.slice(0, 4).join(", ")}.` }];
  }
  const countries = [...new Set(t.locations.map((l) => l.country).filter(Boolean))].sort();
  return [[], { name: "Location", status: "note", reason: `No sites near ${where}. Sites are in ${countries.slice(0, 4).join(", ") || "places not listed"}.` }];
}

export function matchTrial(p: PatientProfile, t: Trial, health: HealthProfile | null = null): MatchResult {
  const criteria = splitCriteria(t.criteria_text);
  const checks: Check[] = [checkStatus(t), checkCondition(p, t), checkAge(p, t), checkSex(p, t)];
  if (p.healthy_volunteer && !t.healthy_volunteers) {
    checks.push({ name: "Healthy volunteers", status: "fail", reason: "The trial is for people who have the condition, not healthy volunteers." });
  }
  const preg = checkPregnancy(p, criteria.exclusion);
  if (preg) checks.push(preg);
  checks.push(...checkOtherTerms(p, criteria.exclusion));
  if (health) checks.push(...healthChecks(health, criteria.exclusion, p.conditions));
  const [sites, loc] = checkLocation(p, t);
  if (loc) checks.push(loc);

  const verdict: Verdict = checks.some((c) => c.status === "fail") ? "unlikely"
    : checks.some((c) => c.status === "unknown" || c.status === "flag") ? "possible" : "likely";
  return {
    trial: t, verdict, checks, flags: checks.filter((c) => c.status === "flag").length, nearby_sites: sites,
    plain_inclusion: criteria.inclusion.slice(0, 6).map((l) => plainWords(l)),
    plain_exclusion: criteria.exclusion.slice(0, 6).map((l) => plainWords(l)),
  };
}

export function rank(p: PatientProfile, trials: Trial[], health: HealthProfile | null = null): MatchResult[] {
  const key = (r: MatchResult) =>
    RANK[r.verdict] * 1000 + (r.flags ? 0 : 200) + (r.nearby_sites.length ? 100 : 0) + r.checks.filter((c) => c.status === "pass").length;
  return trials.map((t) => matchTrial(p, t, health)).sort((a, b) => key(b) - key(a));
}

/** The shape sent to the browser. */
export function toJson(r: MatchResult) {
  const t = r.trial;
  return {
    nct_id: t.nct_id, title: t.title, url: trialUrl(t), status: t.status, phases: t.phases,
    interventions: t.interventions.slice(0, 5), summary: t.summary.slice(0, 600),
    verdict: r.verdict, checks: r.checks, flags: r.flags, nearby_sites: r.nearby_sites.slice(0, 3),
    site_count: t.locations.length, plain_inclusion: r.plain_inclusion, plain_exclusion: r.plain_exclusion,
  };
}

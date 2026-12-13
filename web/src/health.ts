/**
 * A signed-in user's own health details, kept encrypted and used only when they tick
 * "Use my health details" on a search. Each detail is compared with the trial's
 * exclusion rules ("who can't join"). A hit never hides a trial: it adds a "flag"
 * check that quotes the rule, so the person can ask the study team.
 */
import { findLines, plainWords } from "./criteria";
import type { Check } from "./match";
import type { PatientProfile } from "./profile";

export interface HealthItem { id: string; label: string; pattern: string }

/** Yes/no details that trials commonly rule people out for. */
export const HEALTH_ITEMS: HealthItem[] = [
  { id: "pregnant", label: "Pregnant", pattern: "pregnan" },
  { id: "breastfeeding", label: "Breastfeeding", pattern: "breast-?\\s?feed|lactat|nursing" },
  { id: "smoker", label: "Smoke, vape or use nicotine", pattern: "smok|tobacco|nicotine|\\bvap(e|ing)" },
  { id: "alcohol_drugs", label: "Alcohol or drug use problem", pattern: "alcohol|substance (use|abuse)|drug (abuse|use disorder|dependence)|addiction" },
  { id: "heart", label: "Heart attack, stroke or heart failure", pattern: "myocardial infarction|heart attack|stroke|cerebrovascular|heart failure|cardiac|cardiovascular|angina" },
  { id: "kidney", label: "Kidney problems", pattern: "renal|kidney|creatinine|\\begfr\\b|dialysis" },
  { id: "liver", label: "Liver problems", pattern: "hepatic|liver|cirrhosis|bilirubin" },
  { id: "infection", label: "HIV, hepatitis B or hepatitis C", pattern: "\\bhiv\\b|hepatitis|\\bhbv\\b|\\bhcv\\b" },
  { id: "cancer", label: "Cancer in the last 5 years", pattern: "malignan|cancer|carcinoma|neoplasm" },
  { id: "seizures", label: "Seizures or epilepsy", pattern: "seizure|epilep|convuls" },
  { id: "mental_health", label: "Serious mental health condition", pattern: "psychiatric|schizophren|bipolar|psychos|psychotic|suicid" },
  { id: "immune", label: "Weakened immune system or immune-suppressing drugs", pattern: "immunosuppress|immunodeficien|immunocompromis|corticosteroid|\\bsteroids?\\b" },
  { id: "blood_thinners", label: "Take blood thinners", pattern: "anticoagul|blood thinner|warfarin|heparin|apixaban|rivaroxaban|dabigatran|antiplatelet|clopidogrel" },
  { id: "recent_surgery", label: "Surgery in the last 6 months", pattern: "surger|surgical|operation" },
  { id: "implant", label: "Pacemaker or metal implant", pattern: "pacemaker|defibrillator|metal|implant|\\bmri\\b" },
  { id: "other_trial", label: "In another trial in the last 30 days", pattern: "investigational|(another|other|concurrent) (clinical |interventional )?(trial|study)" },
];

const ITEM_IDS = new Set(HEALTH_ITEMS.map((i) => i.id));
const MAX_LIST = 12;
const MAX_TERM = 60;

export interface HealthProfile {
  birth_year: number | null;
  sex: "female" | "male" | null;
  flags: string[];            // ids from HEALTH_ITEMS the user ticked
  conditions: string[];       // other conditions, in their own words
  medications: string[];
  allergies: string[];
}

export function emptyHealth(): HealthProfile {
  return { birth_year: null, sex: null, flags: [], conditions: [], medications: [], allergies: [] };
}

function cleanList(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;\n]/) : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const s = item.trim().replace(/\s+/g, " ").slice(0, MAX_TERM);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

/** Keep only known fields with sane values; anything else is dropped. */
export function cleanHealth(v: unknown, now = new Date()): HealthProfile {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const year = Number(o.birth_year);
  const thisYear = now.getUTCFullYear();
  return {
    birth_year: Number.isInteger(year) && year >= thisYear - 120 && year <= thisYear ? year : null,
    sex: o.sex === "female" || o.sex === "male" ? o.sex : null,
    flags: Array.isArray(o.flags) ? [...new Set(o.flags.filter((f): f is string => typeof f === "string" && ITEM_IDS.has(f)))] : [],
    conditions: cleanList(o.conditions),
    medications: cleanList(o.medications),
    allergies: cleanList(o.allergies),
  };
}

export const isEmptyHealth = (h: HealthProfile) =>
  h.birth_year === null && h.sex === null && !h.flags.length && !h.conditions.length && !h.medications.length && !h.allergies.length;

/** Fill gaps in what the search said (age, sex, pregnancy) from the user's own details. */
export function withHealth(p: PatientProfile, h: HealthProfile, now = new Date()): PatientProfile {
  const out = { ...p };
  if (out.age === null && h.birth_year !== null) out.age = now.getUTCFullYear() - h.birth_year;
  if (out.sex === null && h.sex) out.sex = h.sex;
  if (out.pregnant === null && h.flags.includes("pregnant")) out.pregnant = true;
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Pattern for a term in the user's own words: its longest word, as a stem. */
function termPattern(term: string): string | null {
  const words = term.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const longest = words.filter((w) => w.length >= 3).sort((a, b) => b.length - a.length)[0];
  if (!longest) return null;
  const stem = longest.length > 6 ? longest.slice(0, 6) : longest;
  return `\\b${escape(stem)}`;
}

const quote = (line: string) => `“${plainWords(line, 160)}”`;

function flag(name: string, line: string): Check {
  return { name, status: "flag", reason: `This may rule you out. The trial says people can't join if: ${quote(line)} Ask the study team.` };
}

/** One "flag" check for each health detail that matches a "who can't join" rule. */
export function healthChecks(h: HealthProfile, exclusion: string[], searched: string[] = []): Check[] {
  const checks: Check[] = [];
  for (const item of HEALTH_ITEMS) {
    if (!h.flags.includes(item.id) || item.id === "pregnant") continue; // pregnancy has its own check
    const lines = findLines(exclusion, item.pattern);
    if (lines.length) checks.push(flag(item.label, lines[0]));
  }
  const lists: [string, string[]][] = [["Your condition", h.conditions], ["Your medicine", h.medications], ["Your allergy", h.allergies]];
  for (const [kind, terms] of lists) {
    for (const term of terms) {
      const pattern = termPattern(term);
      if (!pattern) continue;
      // The condition being searched for is what the trial is about, not a reason to rule you out.
      if (kind === "Your condition" && searched.some((c) => new RegExp(pattern, "i").test(c))) continue;
      const lines = findLines(exclusion, pattern);
      if (lines.length) checks.push(flag(`${kind}: ${term}`, lines[0]));
    }
  }
  return checks;
}

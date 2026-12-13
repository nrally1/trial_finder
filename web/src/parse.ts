/**
 * Rule-based parser: free, offline, deterministic. Plain words -> PatientProfile.
 * The AI parser (ai.ts) handles the phrasings these rules miss and falls back to them.
 */
import { emptyProfile, type PatientProfile } from "./profile";
import {
  AMBIGUOUS_CONDITIONS, CANADIAN_CITIES, CONDITIONS, COUNTRIES, US_CITIES, US_STATES,
} from "./vocab";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (s: string, flags = "") => new RegExp(`\\b${esc(s)}\\b`, flags);

const FEMALE = /\b(woman|women|female|girl|lady|mother|mom|mum|daughter|wife|sister|grandmother|grandma|aunt|she|her)\b/;
const MALE = /\b(man|men|male|boy|guy|father|dad|son|husband|brother|grandfather|grandpa|uncle|he|him|his)\b/;

const AGE_PATTERNS: RegExp[] = [
  /\b(\d{1,3})[\s-]*(?:years?|yrs?)[\s-]*old\b/,
  /\b(\d{1,3})[\s-]*(?:y\/?o|yo)\b/,
  /\b(?:i am|i'm|im|aged?|age of|turned|is|she's|he's|she is|he is)\s+(\d{1,3})\b(?!\.\d)(?!\s*(?:%|percent|mg|kg|lbs?|pounds|weeks|months|days))/,
  /\b(\d{1,3})\s+(?:years?|yrs?)\b/,
  /\b(?:son|daughter|mother|mom|mum|father|dad|wife|husband|sister|brother|partner|grandma|grandpa)\s*[,(]\s*(\d{1,3})\b/,
  /(?:^|,)\s*(\d{1,3})\s*(?:,|\.|$)/,
];

export function findAge(text: string): number | null {
  const shorthand = text.match(/\b(\d{1,3})\s?[MF]\b/); // "45M", "34 F" (capitals only)
  const lowered = text.toLowerCase();
  const candidates = [shorthand, ...AGE_PATTERNS.map((p) => lowered.match(p))];
  for (const m of candidates) {
    if (m) {
      const age = Number(m[1]);
      if (age > 0 && age <= 110) return age;
    }
  }
  return null;
}

export function findSex(text: string): "female" | "male" | null {
  if (/\b\d{1,3}\s?F\b/.test(text)) return "female";
  if (/\b\d{1,3}\s?M\b/.test(text)) return "male";
  const lowered = text.toLowerCase();
  const f = lowered.match(FEMALE);
  const m = lowered.match(MALE);
  if (f && m) return (f.index ?? 0) < (m.index ?? 0) ? "female" : "male";
  if (f) return "female";
  if (m) return "male";
  return null;
}

export function findPregnant(text: string): boolean | null {
  const lowered = text.toLowerCase();
  if (/\b(not|n't|never been)\s+(currently\s+)?pregnan/.test(lowered) || lowered.includes("no pregnancy")) {
    return false;
  }
  if (/\bpregnan|\bexpecting a baby\b/.test(lowered)) return true;
  return null;
}

const FILLER = /^(?:a|an|the|my|his|her|their|our|some|been|being|got|recently|newly|just|already|diagnosed|with|of)\s+/;
const NOT_CONDITIONS = new Set([
  "me", "him", "her", "them", "us", "it", "kids", "children", "family", "pain", "problems", "issues",
  "a condition", "condition", "disease", "illness", "health problems", "no symptoms", "symptoms",
]);

/**
 * Turns a condition name the registry doesn't know us for into a clean search term:
 * lower case, plain characters, no leading filler words. Returns null for junk.
 */
export function cleanConditionTerm(raw: string): string | null {
  let s = raw.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}' -]+/gu, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4 && FILLER.test(s); i++) s = s.replace(FILLER, "");
  s = s.slice(0, 60).trim();
  if (s.length < 3 || NOT_CONDITIONS.has(s) || /^\d/.test(s)) return null;
  return s;
}

/** Known conditions win; otherwise the cleaned term itself is the condition. */
export function canonicalConditions(names: string[]): string[] {
  const out: string[] = [];
  for (const n of names) {
    const known = findConditions(n);
    if (known.length) out.push(...known);
    else {
      const free = cleanConditionTerm(n);
      if (free) out.push(free);
    }
  }
  return [...new Set(out)];
}

// "with scoliosis", "has a rare kidney disease", "diagnosed with lupus, and lives in Ohio"
const FREE_CONDITION =
  /\b(?:diagnosed with|suffers? from|suffering from|living with|lives with|has|have|having|with)\s+([\p{L}' -]{3,60}?)(?=\s*(?:[,.;:!?()]|$|\band\b|\bbut\b|\bin\b|\bfrom\b|\bnear\b|\bfor\b|\bsince\b|\bwho\b|\bthat\b|\bwe\b|\bi\b|\bliving\b|\blives?\b|\bage\b|\baged\b|\b\d))/u;

/** Last resort for conditions outside the word lists: the words after "with" or "has". */
export function findFreeCondition(text: string): string | null {
  const m = text.toLowerCase().match(FREE_CONDITION);
  return m ? cleanConditionTerm(m[1]) : null;
}

/** Canonical condition names mentioned in the text, in order of appearance. */
export function findConditions(text: string): string[] {
  const lowered = text.toLowerCase();
  const hits: [number, string][] = [];
  for (const [canonical, phrases] of Object.entries(CONDITIONS)) {
    const positions = phrases
      .filter((p) => new RegExp(`\\b${esc(p)}`).test(lowered))
      .map((p) => lowered.indexOf(p))
      .filter((i) => i >= 0);
    if (positions.length) hits.push([Math.min(...positions), canonical]);
  }
  if (!hits.some(([, c]) => c.includes("diabetes"))) {
    for (const [w, canonical] of Object.entries(AMBIGUOUS_CONDITIONS)) {
      const m = lowered.match(word(w));
      if (m) {
        hits.push([m.index ?? 0, canonical]);
        break;
      }
    }
  }
  return hits.sort((a, b) => a[0] - b[0]).map(([, c]) => c);
}

function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function findLocation(text: string): { city: string | null; state: string | null; country: string | null } {
  const lowered = text.toLowerCase();
  let city: string | null = null;
  let state: string | null = null;
  let country: string | null = null;

  for (const [name, st] of Object.entries(US_CITIES)) {
    if (word(name).test(lowered)) {
      [city, state, country] = [name === "nyc" ? "New York" : titleCase(name), st, "United States"];
      break;
    }
  }
  if (!city) {
    for (const [name, province] of Object.entries(CANADIAN_CITIES)) {
      if (word(name).test(lowered)) {
        [city, state, country] = [titleCase(name), province, "Canada"];
        break;
      }
    }
  }
  if (!state) {
    for (const full of Object.values(US_STATES)) {
      if (full === "Washington" && /washington,? d\.?c/.test(lowered)) {
        [state, country] = ["District of Columbia", "United States"];
        break;
      }
      if (word(full.toLowerCase()).test(lowered)) {
        [state, country] = [full, "United States"];
        break;
      }
    }
  }
  if (!state) {
    const m = text.match(/,\s*([A-Z]{2})\b/); // "Austin, TX"
    if (m && US_STATES[m[1]]) [state, country] = [US_STATES[m[1]], "United States"];
  }
  if (!country) {
    for (const [key, value] of Object.entries(COUNTRIES)) {
      // Short codes must be written in capitals so the pronoun "us" isn't read as a country.
      const hit = key.length <= 3
        ? new RegExp(`\\b${esc(key.toUpperCase())}(?![\\w])`).test(text)
        : word(key).test(lowered);
      if (hit) {
        country = value;
        break;
      }
    }
  }
  return { city, state, country };
}

const OTHER_TERMS = [
  "on insulin", "metformin", "chemo(?:therapy)?", "radiation", "surgery", "inhaler", "steroids?",
  "dialysis", "smok(?:e|er|ing)", "breastfeeding", "pacemaker", "kidney disease", "liver disease",
  "hiv", "stroke", "heart attack", "epilepsy|seizures?", "cancer",
];

function findOtherTerms(text: string, conditions: string[]): string[] {
  const lowered = text.toLowerCase();
  const terms: string[] = [];
  for (const pattern of OTHER_TERMS) {
    const m = lowered.match(new RegExp(`\\b(?:${pattern})\\b`));
    if (m && !conditions.some((c) => c.includes(m[0]))) terms.push(m[0]);
  }
  return terms;
}

export function parseRules(text: string): PatientProfile {
  const known = findConditions(text);
  const free = known.length ? null : findFreeCondition(text);
  const conditions = free ? [free] : known;
  const lowered = text.toLowerCase();
  return {
    ...emptyProfile(),
    conditions,
    age: findAge(text),
    sex: findSex(text),
    pregnant: findPregnant(text),
    healthy_volunteer: /healthy volunteer|i(?:'m| am) healthy/.test(lowered),
    ...findLocation(text),
    other_terms: findOtherTerms(text, conditions),
  };
}

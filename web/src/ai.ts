/**
 * Reads a free-text description with a model on Workers AI (free daily allowance),
 * using JSON mode so the answer always fits the profile shape. Any failure, or an
 * exhausted budget, falls back to the rule-based parser, so search never breaks.
 */
import { parseRules, canonicalConditions } from "./parse";
import { emptyProfile, type PatientProfile } from "./profile";
import { COUNTRIES, US_STATES } from "./vocab";

export const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
// Workers AI price for this model, in neurons per token (input, output).
const NEURONS_IN = 0.026668, NEURONS_OUT = 0.204805;

const SYSTEM =
  "You extract structured facts from a short message where someone describes a patient " +
  "(themselves or a relative) to find clinical trials. The message may be in any language. " +
  "Only record facts that are stated or clearly implied. Never guess age, sex or pregnancy; use null when unsure. " +
  "For conditions, list every illness or diagnosis the patient has, using its standard English medical name " +
  "(for example scoliosis, lupus, multiple sclerosis). Never list a condition the message doesn't mention. " +
  "Put treatments and medicines in other_terms, in English. " +
  "Use full US state names and English country names. If the patient is a relative, describe the relative, not the writer.";

const nullable = (type: string, extra: object = {}) => ({ anyOf: [{ type, ...extra }, { type: "null" }] });

export const SCHEMA = {
  type: "object",
  properties: {
    conditions: { type: "array", items: { type: "string" }, maxItems: 5 },
    age: nullable("integer"),
    sex: nullable("string", { enum: ["female", "male"] }),
    pregnant: nullable("boolean"),
    healthy_volunteer: { type: "boolean" },
    city: nullable("string"),
    state: nullable("string"),
    country: nullable("string"),
    other_terms: { type: "array", items: { type: "string" } },
  },
  required: ["conditions", "age", "sex", "pregnant", "healthy_volunteer", "city", "state", "country", "other_terms"],
};

const str = (v: unknown, max = 60) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

function normalizeState(v: string | null): string | null {
  if (!v) return null;
  if (US_STATES[v.toUpperCase()]) return US_STATES[v.toUpperCase()];
  const full = Object.values(US_STATES).find((s) => s.toLowerCase() === v.toLowerCase());
  return full ?? v;
}

function normalizeCountry(v: string | null): string | null {
  if (!v) return null;
  return COUNTRIES[v.toLowerCase()] ?? v;
}

/** Turns whatever the model returned into a valid profile, filling gaps from the rules. */
export function cleanProfile(raw: unknown, rules: PatientProfile): PatientProfile {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const p = emptyProfile();
  const listed = Array.isArray(r.conditions) ? r.conditions.filter((c): c is string => typeof c === "string") : [];
  const mapped = canonicalConditions(listed.slice(0, 5));
  p.conditions = (mapped.length ? mapped : rules.conditions).slice(0, 5);
  const age = typeof r.age === "number" && r.age >= 0 && r.age < 125 ? Math.floor(r.age) : null;
  p.age = age ?? rules.age;
  p.sex = r.sex === "female" || r.sex === "male" ? r.sex : rules.sex;
  p.pregnant = typeof r.pregnant === "boolean" ? r.pregnant : rules.pregnant;
  if (p.sex === "male" && p.pregnant) p.pregnant = null;
  p.healthy_volunteer = r.healthy_volunteer === true || rules.healthy_volunteer;
  p.city = str(r.city) ?? rules.city;
  p.state = normalizeState(str(r.state)) ?? rules.state;
  p.country = normalizeCountry(str(r.country)) ?? rules.country;
  if (!p.country && p.state && Object.values(US_STATES).includes(p.state)) p.country = "United States";
  const terms = Array.isArray(r.other_terms)
    ? r.other_terms.map((t) => str(t, 40)).filter((t): t is string => t !== null)
    : [];
  p.other_terms = [...new Set([...terms, ...rules.other_terms])].slice(0, 8);
  return p;
}

/** The parts of a Workers AI chat answer we read. Older models put the text in response, newer ones in choices. */
interface AiOutput {
  response?: unknown;
  choices?: { message?: { content?: unknown } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export interface AiResult { profile: PatientProfile; parser: "ai" | "rules"; neurons: number }

export async function parseWithAI(ai: Ai | undefined, text: string): Promise<AiResult> {
  const rules = parseRules(text);
  if (!ai) return { profile: rules, parser: "rules", neurons: 0 };
  try {
    // The model id and options aren't in the generated binding types, hence the casts on the call itself.
    const out = (await ai.run(MODEL as any, {
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: text.slice(0, 2000) }],
      response_format: { type: "json_schema", json_schema: SCHEMA },
      max_tokens: 300,
      temperature: 0,
    } as any)) as AiOutput;
    const usage = out?.usage ?? {};
    const neurons = (usage.prompt_tokens ?? 900) * NEURONS_IN + (usage.completion_tokens ?? 120) * NEURONS_OUT;
    let raw: unknown = out?.response ?? out?.choices?.[0]?.message?.content;
    if (typeof raw === "string") raw = JSON.parse(raw);
    if (!raw || typeof raw !== "object") throw new Error("empty answer");
    return { profile: cleanProfile(raw, rules), parser: "ai", neurons };
  } catch {
    return { profile: rules, parser: "rules", neurons: 50 };
  }
}

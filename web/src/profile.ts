import { displayName } from "./vocab";

/** The structured patient profile every parser produces and every check reads. */
export interface PatientProfile {
  conditions: string[];
  age: number | null;
  sex: "female" | "male" | null;
  pregnant: boolean | null;
  healthy_volunteer: boolean;
  city: string | null;
  state: string | null;
  country: string | null;
  other_terms: string[];
}

export function emptyProfile(): PatientProfile {
  return {
    conditions: [], age: null, sex: null, pregnant: null, healthy_volunteer: false,
    city: null, state: null, country: null, other_terms: [],
  };
}

/** One-line read-back of what we understood, shown to the user. */
export function summarize(p: PatientProfile): string {
  const parts: string[] = [];
  if (p.age !== null) parts.push(`${p.age} years old`);
  if (p.sex) parts.push(p.sex);
  if (p.conditions.length) parts.push("with " + p.conditions.map(displayName).join(", "));
  if (p.pregnant) parts.push("pregnant");
  const place = [p.city, p.state, p.country].filter(Boolean).join(", ");
  if (place) parts.push("near " + place);
  return parts.length ? parts.join("; ") : "Nothing specific yet";
}

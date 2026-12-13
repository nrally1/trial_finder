/** Split free-text eligibility into inclusion and exclusion bullets, and rewrite jargon. */
import { GLOSSARY } from "./vocab";

const INCLUSION = /^\s*(key\s+)?inclusion criteria\b/i;
const EXCLUSION = /^\s*(key\s+)?exclusion criteria\b/i;
const BULLET = /^\s*(?:[*\-•]|\d+[.)])\s+/;

export interface Criteria { inclusion: string[]; exclusion: string[] }

export function splitCriteria(text: string): Criteria {
  const result: Criteria = { inclusion: [], exclusion: [] };
  let current: string[] | null = null;
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (INCLUSION.test(line)) { current = result.inclusion; continue; }
    if (EXCLUSION.test(line)) { current = result.exclusion; continue; }
    current ??= result.inclusion; // text before any heading counts as inclusion
    const cleaned = line.replace(BULLET, "").trim();
    if (BULLET.test(raw) || !current.length) current.push(cleaned);
    else current[current.length - 1] += " " + cleaned; // wrapped continuation line
  }
  return result;
}

export function findLines(lines: string[], pattern: string): string[] {
  const rx = new RegExp(pattern, "i");
  return lines.filter((l) => rx.test(l));
}

/** Swap common jargon for plain words and trim very long bullets. */
export function plainWords(line: string, maxLen = 220): string {
  let out = line;
  for (const [term, plain] of Object.entries(GLOSSARY)) {
    const rx = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    out = out.replace(rx, plain);
  }
  if (out.length > maxLen) out = out.slice(0, maxLen).replace(/\s+\S*$/, "") + "...";
  return out;
}

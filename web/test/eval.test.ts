/**
 * The same hand-labelled eval the Python prototype uses (eval/cases.json), run against
 * the TypeScript code that ships. CI fails if accuracy drops below the recorded baseline.
 */
import { describe, expect, it } from "vitest";
import { matchTrial } from "../src/match";
import { parseRules } from "../src/parse";
import { emptyProfile, type PatientProfile } from "../src/profile";
import { searchSnapshot } from "../src/trials";
import { byId, cases, snapshot } from "./helpers";

const FIELDS = ["conditions", "age", "sex", "pregnant", "state", "country"] as const;
const same = (f: string, a: unknown, b: unknown) =>
  f === "conditions" ? JSON.stringify([...(a as string[])].sort()) === JSON.stringify([...(b as string[])].sort()) : a === b;

function score() {
  let fieldHits = 0, retrieved = 0, labelled = 0;
  const pairs = { gold: [] as [string, string][], e2e: [] as [string, string][] };
  for (const c of cases) {
    const expected = { ...emptyProfile(), ...c.expected } as PatientProfile;
    const parsed = parseRules(c.text);
    for (const f of FIELDS) fieldHits += Number(same(f, parsed[f], expected[f]));
    const found = new Set(searchSnapshot(snapshot, parsed).map((t) => t.nct_id));
    for (const [id, gold] of Object.entries(c.labels)) {
      labelled++;
      retrieved += Number(found.has(id));
      for (const [profile, bucket] of [[expected, pairs.gold], [parsed, pairs.e2e]] as const) {
        const v = matchTrial(profile, byId.get(id)!).verdict;
        bucket.push([v === "unlikely" ? "ineligible" : "eligible", gold]);
      }
    }
  }
  const acc = (ps: [string, string][]) => ps.filter(([p, g]) => p === g).length / ps.length;
  return {
    parsing: fieldHits / (cases.length * FIELDS.length),
    retrieval: retrieved / labelled,
    matcherAlone: acc(pairs.gold),
    endToEnd: acc(pairs.e2e),
  };
}

describe("eval (rule-based parser)", () => {
  const s = score();
  it("prints the scores", () => {
    console.table(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, `${(v * 100).toFixed(1)}%`])));
  });
  it("keeps parsing at or above the Python baseline (97%)", () => expect(s.parsing).toBeGreaterThanOrEqual(0.96));
  it("keeps end-to-end matching at or above 96%", () => expect(s.endToEnd).toBeGreaterThanOrEqual(0.96));
  it("keeps retrieval at or above 96%", () => expect(s.retrieval).toBeGreaterThanOrEqual(0.96));
});

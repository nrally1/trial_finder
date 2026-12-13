import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { trialFromApi, type Trial } from "../src/trials";

const root = fileURLToPath(new URL("../../", import.meta.url));

export const snapshot: Trial[] = JSON.parse(readFileSync(root + "data/snapshot/trials.json", "utf8")).studies.map(trialFromApi);
export const byId = new Map(snapshot.map((t) => [t.nct_id, t]));
export const cases = JSON.parse(readFileSync(root + "eval/cases.json", "utf8")).cases as {
  id: string; text: string; expected: Record<string, unknown>; labels: Record<string, string>;
}[];

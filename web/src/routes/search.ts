/**
 * POST /api/match: read the description (AI for signed-in users within the daily budget,
 * rules otherwise), find recruiting trials, rank them, and save the search if asked.
 */
import { parseWithAI, cleanProfile } from "../ai";
import { safeTrack } from "../analytics";
import { randomToken, seal } from "../crypto";
import type { Env, User } from "../env";
import { withHealth } from "../health";
import { HttpError, body, json } from "../http";
import { LIMITS, add, take, used } from "../limits";
import { rank, toJson } from "../match";
import { parseRules } from "../parse";
import { emptyProfile, summarize, type PatientProfile } from "../profile";
import { visitorKey } from "../session";
import { searchLive, searchSnapshot, trialFromApi, type Trial } from "../trials";
import { loadHealth } from "./account";

const MAX_TEXT = 2000;

let snapshotCache: Trial[] | null = null;

async function snapshot(env: Env): Promise<Trial[]> {
  if (snapshotCache) return snapshotCache;
  if (!env.SNAPSHOT_URL) return [];
  const res = await fetch(env.SNAPSHOT_URL, { cf: { cacheTtl: 86400, cacheEverything: true } } as RequestInit);
  if (!res.ok) return [];
  const data = (await res.json()) as { studies: unknown[] };
  snapshotCache = data.studies.map(trialFromApi);
  return snapshotCache;
}

/** Live results from ClinicalTrials.gov, or the saved snapshot when the registry can't be reached. */
async function findTrials(env: Env, profile: PatientProfile): Promise<{ trials: Trial[]; source: string }> {
  try {
    const trials = await searchLive(profile, 40, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }));
    return { trials, source: "live" };
  } catch {
    return { trials: searchSnapshot(await snapshot(env), profile), source: "snapshot" };
  }
}

export async function handleMatch(req: Request, env: Env, user: User | null) {
  const b = await body<{ text?: unknown; profile?: unknown; save?: unknown; label?: unknown; use_health?: unknown }>(req);
  const text = typeof b.text === "string" ? b.text.trim().slice(0, MAX_TEXT) : "";
  if (!text && !b.profile) throw new HttpError(400, "Describe the patient first.");

  const allowed = user
    ? await take(env.DB, `search:user:${user.id}`, LIMITS.searchPerUser)
    : await take(env.DB, `search:ip:${await visitorKey(req, env)}`, LIMITS.searchPerVisitor);
  if (!allowed) {
    throw new HttpError(429, user
      ? "You've reached today's search limit. It resets at midnight UTC."
      : "You've reached today's limit for visitors. Create a free account for more searches.");
  }

  let profile: PatientProfile;
  let parser = "rules";
  let aiNote: string | null = null;
  if (b.profile && typeof b.profile === "object") {
    profile = cleanProfile(b.profile, emptyProfile()); // the user corrected what we understood
    parser = "edited";
  } else if (user && env.AI) {
    const budgetLeft = (await used(env.DB, "ai:neurons")) < LIMITS.aiNeuronsPerDay;
    if (budgetLeft && (await take(env.DB, `ai:user:${user.id}`, LIMITS.aiPerUser))) {
      const r = await parseWithAI(env.AI, text);
      await add(env.DB, "ai:neurons", r.neurons);
      profile = r.profile;
      parser = r.parser;
      if (r.parser === "ai") await safeTrack(env.DB, "ai_read");
      if (r.parser === "rules") aiNote = "The AI reader didn't answer, so the basic reader was used.";
    } else {
      profile = parseRules(text);
      aiNote = "Today's free AI reading is used up, so the basic reader was used.";
    }
  } else {
    profile = parseRules(text);
  }

  if (!profile.conditions.length) {
    return json({ profile, summary: summarize(profile), parser, ai_note: aiNote, source: null, results: [],
      message: "We couldn't tell which condition to search for. Try naming it, for example “type 2 diabetes”." });
  }

  // The user's own health details apply only when they ask, since a search may be for someone else.
  const health = b.use_health === true && user ? await loadHealth(env, user) : null;
  const matchProfile = health ? withHealth(profile, health) : profile;

  const { trials, source } = await findTrials(env, profile);
  const results = rank(matchProfile, trials, health).map(toJson);
  await safeTrack(env.DB, "search", user ? "signed_in" : "signed_out");

  let saved: string | null = null;
  if (b.save === true && user && text) {
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM saved_searches WHERE user_id = ?").bind(user.id).first<{ n: number }>();
    if ((count?.n ?? 0) < LIMITS.savedPerUser) {
      const label = typeof b.label === "string" && b.label.trim() ? b.label.trim().slice(0, 60) : summarize(profile).slice(0, 60);
      const sealed = await seal(env.DATA_KEY, { text, profile, label }, user.id);
      saved = randomToken(12);
      await env.DB.prepare("INSERT INTO saved_searches (id, user_id, iv, data, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(saved, user.id, sealed.iv, sealed.data, Date.now()).run();
      await safeTrack(env.DB, "save_search");
    }
  }
  return json({ profile, summary: summarize(profile), parser, ai_note: aiNote, source, results, saved, used_health: !!health });
}

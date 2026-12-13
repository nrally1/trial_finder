/**
 * Trial Finder on Cloudflare: one Worker serves the pages and the JSON API.
 * D1 holds accounts (passkeys only), sessions, opt-in encrypted saved searches, daily
 * usage counters and cookie-free daily analytics totals. Workers AI reads descriptions for signed-in users; everyone
 * else, and everyone once the free AI budget is used up, gets the rule-based reader.
 */
import { parseWithAI, cleanProfile } from "./ai";
import { b64url, hmac, open, randomBytes, randomToken, seal, sha256b64 } from "./crypto";
import { LIMITS, add, prune, take, used } from "./limits";
import { isBot, isOwner, pruneAnalytics, recordClick, recordPageview, safeTrack, stats } from "./analytics";
import { HEALTH_ITEMS, cleanHealth, isEmptyHealth, withHealth, type HealthProfile } from "./health";
import { rank, toJson } from "./match";
import { parseRules } from "./parse";
import { emptyProfile, summarize, type PatientProfile } from "./profile";
import { searchLive, searchSnapshot, trialFromApi, type Trial } from "./trials";
import { ALGS, verifyAssertion, verifyRegistration } from "./webauthn";
import INDEX_HTML from "../public/index.html";
import PRIVACY_HTML from "../public/privacy.html";
import ADMIN_HTML from "../public/admin.html";
import STYLES from "../public/styles.css";
import APP_JS from "../dist/app.js.txt";
import TRACK_JS from "../dist/track.js.txt";
import ADMIN_JS from "../dist/admin.js.txt";

export interface Env {
  DB: D1Database;
  AI?: Ai;
  DATA_KEY: string;           // secret: encrypts saved searches and health details, and keys the IP hash
  SNAPSHOT_URL?: string;      // offline sample used when ClinicalTrials.gov can't be reached
}

const SESSION_COOKIE = "__Host-tf_session";
const SESSION_DAYS = 30;
const MAX_TEXT = 2000;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// ---------------------------------------------------------------- responses

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Strict-Transport-Security": "max-age=31536000",
};

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...extra },
  });
}

function page(body: string, type: string, cache = "public, max-age=300"): Response {
  return new Response(body, { headers: { "Content-Type": type, "Cache-Control": cache, ...SECURITY_HEADERS } });
}

async function body<T = any>(req: Request): Promise<T> {
  if (Number(req.headers.get("Content-Length") ?? 0) > 32_000) throw new HttpError(413, "Request is too large.");
  try { return (await req.json()) as T; } catch { throw new HttpError(400, "Expected a JSON body."); }
}

// ---------------------------------------------------------------- sessions

function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

interface User { id: string; name: string; created_at: number }

async function currentUser(req: Request, env: Env): Promise<User | null> {
  const token = cookie(req, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    "SELECT u.id, u.name, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  ).bind(await sha256b64(token), Date.now()).first<User>();
}

async function startSession(env: Env, userId: string): Promise<string> {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256b64(token), userId, Date.now() + SESSION_DAYS * 86400_000).run();
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

const clearCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

async function visitorKey(req: Request, env: Env): Promise<string> {
  const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
  return (await hmac(env.DATA_KEY, "ip:" + ip)).slice(0, 22);
}

// ---------------------------------------------------------------- trials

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

async function findTrials(env: Env, profile: PatientProfile): Promise<{ trials: Trial[]; source: string }> {
  try {
    const trials = await searchLive(profile, 40, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }));
    return { trials, source: "live" };
  } catch {
    return { trials: searchSnapshot(await snapshot(env), profile), source: "snapshot" };
  }
}

// ---------------------------------------------------------------- handlers

async function handleMatch(req: Request, env: Env, user: User | null) {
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

async function loadHealth(env: Env, user: User): Promise<HealthProfile | null> {
  const row = await env.DB.prepare("SELECT iv, data FROM health_profiles WHERE user_id = ?").bind(user.id).first<{ iv: string; data: string }>();
  if (!row) return null;
  try { return cleanHealth(await open(env.DATA_KEY, row, user.id)); } catch { return null; }
}

async function getHealth(env: Env, user: User) {
  const row = await env.DB.prepare("SELECT updated_at FROM health_profiles WHERE user_id = ?").bind(user.id).first<{ updated_at: number }>();
  return json({
    health: await loadHealth(env, user), updated_at: row?.updated_at ?? null,
    items: HEALTH_ITEMS.map(({ id, label }) => ({ id, label })),
  });
}

async function putHealth(req: Request, env: Env, user: User) {
  const health = cleanHealth(await body(req));
  if (isEmptyHealth(health)) {
    await env.DB.prepare("DELETE FROM health_profiles WHERE user_id = ?").bind(user.id).run();
    return json({ health: null, updated_at: null });
  }
  const sealed = await seal(env.DATA_KEY, health, user.id);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO health_profiles (user_id, iv, data, updated_at) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(user_id) DO UPDATE SET iv = excluded.iv, data = excluded.data, updated_at = excluded.updated_at",
  ).bind(user.id, sealed.iv, sealed.data, now).run();
  await safeTrack(env.DB, "health_save");
  return json({ health, updated_at: now });
}

function hostInfo(req: Request) {
  const url = new URL(req.url);
  return { origin: url.origin, rpId: url.hostname };
}

async function consumeChallenge(env: Env, id: unknown, purpose: string) {
  if (typeof id !== "string") throw new HttpError(400, "Missing challenge.");
  const row = await env.DB.prepare("DELETE FROM challenges WHERE id = ? RETURNING challenge, purpose, user_id, name, expires_at")
    .bind(id).first<{ challenge: string; purpose: string; user_id: string | null; name: string | null; expires_at: number }>();
  if (!row || row.purpose !== purpose || row.expires_at < Date.now()) throw new HttpError(400, "That sign-in attempt expired. Please try again.");
  return row;
}

async function newChallenge(env: Env, purpose: string, userId: string | null = null, name: string | null = null) {
  const id = randomToken(16), challenge = randomToken(32);
  await env.DB.prepare("INSERT INTO challenges (id, challenge, purpose, user_id, name, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, challenge, purpose, userId, name, Date.now() + 5 * 60_000).run();
  return { id, challenge };
}

async function registerOptions(req: Request, env: Env) {
  const b = await body<{ name?: unknown }>(req);
  const name = typeof b.name === "string" ? b.name.trim().replace(/\s+/g, " ").slice(0, 40) : "";
  if (!name) throw new HttpError(400, "Pick a name for your account.");
  if (!(await take(env.DB, `signup:ip:${await visitorKey(req, env)}`, LIMITS.signupsPerVisitor))) {
    throw new HttpError(429, "Too many new accounts from here today. Please try again tomorrow.");
  }
  const userId = b64url(randomBytes(16));
  const { id, challenge } = await newChallenge(env, "register", userId, name);
  const { rpId } = hostInfo(req);
  return json({
    challengeId: id,
    publicKey: {
      challenge, rp: { name: "Trial Finder", id: rpId }, user: { id: userId, name, displayName: name },
      pubKeyCredParams: ALGS.map((alg) => ({ type: "public-key", alg })),
      authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "preferred" },
      attestation: "none", timeout: 120_000,
    },
  });
}

async function registerVerify(req: Request, env: Env) {
  const b = await body<{ challengeId?: unknown; credential?: any }>(req);
  const ch = await consumeChallenge(env, b.challengeId, "register");
  const { origin, rpId } = hostInfo(req);
  let cred;
  try { cred = await verifyRegistration(b.credential, { challenge: ch.challenge, origin, rpId }); }
  catch { throw new HttpError(400, "We couldn't verify that passkey."); }
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)").bind(ch.user_id, ch.name, now),
    env.DB.prepare("INSERT INTO credentials (id, user_id, public_key, counter, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(cred.credentialId, ch.user_id, cred.publicKey, cred.counter, now),
  ]);
  await safeTrack(env.DB, "signup");
  return json({ user: { name: ch.name } }, 200, { "Set-Cookie": await startSession(env, ch.user_id!) });
}

async function loginOptions(req: Request, env: Env) {
  const { id, challenge } = await newChallenge(env, "login");
  return json({ challengeId: id, publicKey: { challenge, rpId: hostInfo(req).rpId, userVerification: "preferred", timeout: 120_000, allowCredentials: [] } });
}

async function loginVerify(req: Request, env: Env) {
  const b = await body<{ challengeId?: unknown; credential?: any }>(req);
  const ch = await consumeChallenge(env, b.challengeId, "login");
  const credId = typeof b.credential?.id === "string" ? b.credential.id : "";
  const stored = await env.DB.prepare("SELECT user_id, public_key, counter FROM credentials WHERE id = ?")
    .bind(credId).first<{ user_id: string; public_key: string; counter: number }>();
  if (!stored) throw new HttpError(400, "That passkey isn't registered here.");
  const { origin, rpId } = hostInfo(req);
  let counter: number;
  try {
    const handle = b.credential.response?.userHandle;
    if (handle && handle !== stored.user_id) throw new Error("user mismatch");
    ({ counter } = await verifyAssertion(b.credential, { challenge: ch.challenge, origin, rpId }, { publicKey: stored.public_key, counter: stored.counter }));
  } catch { throw new HttpError(400, "We couldn't verify that passkey."); }
  await env.DB.prepare("UPDATE credentials SET counter = ? WHERE id = ?").bind(counter, credId).run();
  const user = await env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(stored.user_id).first<{ name: string }>();
  await safeTrack(env.DB, "signin");
  return json({ user }, 200, { "Set-Cookie": await startSession(env, stored.user_id) });
}

async function listSaved(env: Env, user: User) {
  const rows = await env.DB.prepare("SELECT id, iv, data, created_at FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC")
    .bind(user.id).all<{ id: string; iv: string; data: string; created_at: number }>();
  const items = [];
  for (const r of rows.results) {
    try {
      const v = await open<{ text: string; label: string }>(env.DATA_KEY, r, user.id);
      items.push({ id: r.id, label: v.label, text: v.text, created_at: r.created_at });
    } catch { /* a row we can't decrypt is skipped, never shown */ }
  }
  return json({ items });
}

async function deleteAccount(env: Env, user: User) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM saved_searches WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM health_profiles WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM credentials WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM usage WHERE key IN (?, ?)").bind(`search:user:${user.id}`, `ai:user:${user.id}`),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
  ]);
  await safeTrack(env.DB, "account_delete");
  return json({ deleted: true }, 200, { "Set-Cookie": clearCookie });
}

// ---------------------------------------------------------------- analytics

/** Page views and clicks from the browser. Only daily totals are kept; see analytics.ts. */
async function handleEvent(req: Request, env: Env) {
  const noContent = new Response(null, { status: 204, headers: { "Cache-Control": "no-store", ...SECURITY_HEADERS } });
  const ua = req.headers.get("User-Agent") ?? "";
  if (req.headers.get("Sec-GPC") === "1" || req.headers.get("DNT") === "1" || isBot(ua)) return noContent;
  const b = await body<{ type?: unknown; path?: unknown; ref?: unknown; name?: unknown; label?: unknown }>(req);
  if (!(await take(env.DB, `event:ip:${await visitorKey(req, env)}`, LIMITS.eventsPerVisitor))) return noContent;
  if (b.type === "pageview") {
    const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
    const day = new Date().toISOString().slice(0, 10);
    await recordPageview(env.DB, {
      path: typeof b.path === "string" ? b.path : "/", ref: typeof b.ref === "string" ? b.ref : "", ua,
      country: String((req as { cf?: { country?: unknown } }).cf?.country ?? ""),
      selfHost: new URL(req.url).hostname,
      visitorHash: (await hmac(env.DATA_KEY, `visit:${day}:${ip}:${ua}`)).slice(0, 22),
    });
  } else if (b.type === "click") {
    await recordClick(env.DB, b.name, b.label);
  }
  return noContent;
}

// ---------------------------------------------------------------- router

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = req.method;

  if (method === "GET" || method === "HEAD") {
    if (path === "/") return page(INDEX_HTML, "text/html; charset=utf-8");
    if (path === "/privacy") return page(PRIVACY_HTML, "text/html; charset=utf-8");
    if (path === "/app.js") return page(APP_JS, "text/javascript; charset=utf-8");
    if (path === "/track.js") return page(TRACK_JS, "text/javascript; charset=utf-8");
    if (path === "/admin") return page(ADMIN_HTML, "text/html; charset=utf-8", "no-store");
    if (path === "/admin.js") return page(ADMIN_JS, "text/javascript; charset=utf-8");
    if (path === "/styles.css") return page(STYLES, "text/css; charset=utf-8");
  }
  if (!path.startsWith("/api/")) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });

  // Every state-changing call must come from this site's own pages.
  if (method !== "GET" && method !== "HEAD") {
    if (req.headers.get("Origin") !== url.origin) throw new HttpError(403, "Requests must come from this site.");
    if (!(req.headers.get("Content-Type") ?? "").startsWith("application/json") && (method === "POST" || method === "PUT")) {
      throw new HttpError(415, "Expected JSON.");
    }
  }

  const user = await currentUser(req, env);
  const needUser = () => { if (!user) throw new HttpError(401, "Please sign in first."); return user; };

  switch (`${method} ${path}`) {
    case "GET /api/health": return json({ ok: true });
    case "POST /api/event": return handleEvent(req, env);
    case "GET /api/admin/stats": {
      if (!(await isOwner(env.DB, needUser().id))) throw new HttpError(403, "This page is only for the site owner.");
      return json(await stats(env.DB, Number(url.searchParams.get("days") ?? 30)));
    }
    case "POST /api/match": return handleMatch(req, env, user);
    case "POST /api/auth/register/options": return registerOptions(req, env);
    case "POST /api/auth/register/verify": return registerVerify(req, env);
    case "POST /api/auth/login/options": return loginOptions(req, env);
    case "POST /api/auth/login/verify": return loginVerify(req, env);
    case "POST /api/auth/logout": {
      const token = cookie(req, SESSION_COOKIE);
      if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256b64(token)).run();
      return json({ ok: true }, 200, { "Set-Cookie": clearCookie });
    }
    case "GET /api/me": {
      if (!user) return json({ user: null, limits: { searches: LIMITS.searchPerVisitor, ai: 0 } });
      return json({
        user: { name: user.name, created_at: user.created_at },
        limits: { searches: LIMITS.searchPerUser, ai: LIMITS.aiPerUser },
        used: { searches: await used(env.DB, `search:user:${user.id}`), ai: await used(env.DB, `ai:user:${user.id}`) },
      });
    }
    case "GET /api/saved": return listSaved(env, needUser());
    case "GET /api/health-profile": return getHealth(env, needUser());
    case "PUT /api/health-profile": return putHealth(req, env, needUser());
    case "DELETE /api/health-profile": {
      await env.DB.prepare("DELETE FROM health_profiles WHERE user_id = ?").bind(needUser().id).run();
      return json({ health: null, updated_at: null });
    }
    case "DELETE /api/me": return deleteAccount(env, needUser());
  }
  const m = path.match(/^\/api\/saved\/([\w-]{8,40})$/);
  if (m && method === "DELETE") {
    await env.DB.prepare("DELETE FROM saved_searches WHERE id = ? AND user_id = ?").bind(m[1], needUser().id).run();
    return json({ ok: true });
  }
  throw new HttpError(404, "Not found.");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      // Never log request bodies: they can hold health details.
      console.error("unhandled error", e instanceof Error ? e.name : "unknown");
      return json({ error: "Something went wrong on our side. Please try again." }, 500);
    }
  },
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await prune(env.DB);
    await pruneAnalytics(env.DB);
  },
} satisfies ExportedHandler<Env>;

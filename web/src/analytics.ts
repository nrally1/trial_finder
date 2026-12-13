/**
 * First-party, cookie-free analytics. Only daily totals are stored: how many visitors,
 * page views, clicks on named buttons, searches and sign-ups. No IP address, cookie,
 * search text or account id is ever written here.
 *
 * Unique visitors are counted with a keyed hash of (day, IP, browser) that changes every
 * day and is deleted after a few days, so a person can't be followed from one day to the
 * next. Browsers that send Do Not Track or Global Privacy Control aren't counted at all.
 */
import { today } from "./limits";

/** Click names the browser may report. Anything else is ignored. */
export const CLICK_NAMES = new Set([
  "example", "signup_click", "signin_click", "signout", "health_open", "saved_open",
  "filter", "fix_profile", "trial_details", "trial_link", "outbound", "source_code", "privacy",
]);

/** Events the server records itself. */
export type ServerEvent = "search" | "ai_read" | "signup" | "signin" | "save_search" | "health_save" | "account_delete";

export const KEEP_DAYS = 400;

const PAGES = new Set(["/", "/privacy"]);
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor|curl|wget|python|go-http/i;

/** Keeps a label short and plain: lower-case letters, digits, dot, dash and underscore. */
export function cleanLabel(v: unknown, max = 60): string {
  if (typeof v !== "string") return "";
  return v.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, max);
}

export function deviceOf(ua: string): string {
  if (/ipad|tablet|kindle|silk/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) return "tablet";
  if (/mobi|iphone|ipod|android/i.test(ua)) return "mobile";
  return "desktop";
}

export function isBot(ua: string): boolean {
  return !ua || BOT.test(ua);
}

/** The referring site's host name, or "" for direct visits and our own pages. */
export function refHost(ref: unknown, selfHost: string): string {
  if (typeof ref !== "string" || !ref) return "";
  let host = ref;
  try { host = new URL(ref.includes("://") ? ref : `https://${ref}`).hostname; } catch { return ""; }
  host = cleanLabel(host.replace(/^www\./, ""));
  return host && host !== selfHost.replace(/^www\./, "") ? host : "";
}

export async function track(db: D1Database, event: string, label = "", n = 1, day = today()) {
  await db.prepare(
    "INSERT INTO analytics (day, event, label, n) VALUES (?1, ?2, ?3, ?4) " +
    "ON CONFLICT(day, event, label) DO UPDATE SET n = n + ?4",
  ).bind(day, event, label, n).run();
}

/** Never lets a counting problem break the request it rides on. */
export async function safeTrack(db: D1Database, event: ServerEvent, label = "") {
  try { await track(db, event, label); } catch { /* counting is best-effort */ }
}

/** Records one visitor for today if this daily hash hasn't been seen yet. */
export async function countVisitor(db: D1Database, hash: string, day = today()): Promise<boolean> {
  const r = await db.prepare("INSERT OR IGNORE INTO analytics_visitors (day, hash) VALUES (?, ?)").bind(day, hash).run();
  const fresh = (r.meta?.changes ?? 0) > 0;
  if (fresh) await track(db, "visitor", "", 1, day);
  return fresh;
}

export interface PageviewInput { path: string; ref: string; ua: string; country: string; selfHost: string; visitorHash: string }

export async function recordPageview(db: D1Database, v: PageviewInput) {
  const page = PAGES.has(v.path) ? v.path : "other";
  const fresh = await countVisitor(db, v.visitorHash);
  await track(db, "pageview", page);
  if (fresh) {
    // Where people came from, their device and country are counted once per visitor a day.
    await track(db, "referrer", refHost(v.ref, v.selfHost) || "direct");
    await track(db, "device", deviceOf(v.ua));
    await track(db, "country", cleanLabel(v.country, 2) || "unknown");
  }
}

export async function recordClick(db: D1Database, name: unknown, label: unknown): Promise<boolean> {
  if (typeof name !== "string" || !CLICK_NAMES.has(name)) return false;
  await track(db, "click", name);
  const l = cleanLabel(label, 40);
  if (l) await track(db, `click:${name}`, l);
  return true;
}

// ---------------------------------------------------------------- dashboard

export interface Stats {
  days: number; from: string; to: string;
  totals: Record<string, number>;
  accounts: number;
  daily: { day: string; visitors: number; pageviews: number; searches: number; signups: number }[];
  top: Record<"clicks" | "referrers" | "countries" | "devices" | "pages" | "filters" | "outbound", { label: string; n: number }[]>;
}

const dayStr = (d: Date) => d.toISOString().slice(0, 10);

export async function stats(db: D1Database, days: number, now = new Date()): Promise<Stats> {
  days = Math.min(Math.max(Math.round(days) || 30, 1), 365);
  const to = dayStr(now);
  const from = dayStr(new Date(now.getTime() - (days - 1) * 86400_000));

  const rows = (await db.prepare(
    "SELECT day, event, label, n FROM analytics WHERE day >= ? AND day <= ?",
  ).bind(from, to).all<{ day: string; event: string; label: string; n: number }>()).results;
  const accounts = (await db.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>())?.n ?? 0;

  const totals: Record<string, number> = {
    visitors: 0, pageviews: 0, clicks: 0, searches: 0, ai_reads: 0, signups: 0, signins: 0,
    saved_searches: 0, health_saves: 0, deleted_accounts: 0,
  };
  const TOTAL_OF: Record<string, string> = {
    visitor: "visitors", pageview: "pageviews", click: "clicks", search: "searches", ai_read: "ai_reads",
    signup: "signups", signin: "signins", save_search: "saved_searches", health_save: "health_saves",
    account_delete: "deleted_accounts",
  };
  const daily = new Map<string, Stats["daily"][number]>();
  for (let i = 0; i < days; i++) {
    const d = dayStr(new Date(now.getTime() - (days - 1 - i) * 86400_000));
    daily.set(d, { day: d, visitors: 0, pageviews: 0, searches: 0, signups: 0 });
  }
  const groups: Record<string, Map<string, number>> = {};
  const bump = (g: string, label: string, n: number) => {
    const m = (groups[g] ??= new Map());
    m.set(label, (m.get(label) ?? 0) + n);
  };

  for (const r of rows) {
    const t = TOTAL_OF[r.event];
    if (t) totals[t] += r.n;
    const d = daily.get(r.day);
    if (d) {
      if (r.event === "visitor") d.visitors += r.n;
      else if (r.event === "pageview") d.pageviews += r.n;
      else if (r.event === "search") d.searches += r.n;
      else if (r.event === "signup") d.signups += r.n;
    }
    if (r.event === "click") bump("clicks", r.label, r.n);
    else if (r.event === "referrer") bump("referrers", r.label, r.n);
    else if (r.event === "country") bump("countries", r.label, r.n);
    else if (r.event === "device") bump("devices", r.label, r.n);
    else if (r.event === "pageview") bump("pages", r.label, r.n);
    else if (r.event === "click:filter") bump("filters", r.label, r.n);
    else if (r.event === "click:outbound") bump("outbound", r.label, r.n);
  }
  const top = (g: string, limit = 10) =>
    [...(groups[g] ?? new Map()).entries()].map(([label, n]) => ({ label, n }))
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)).slice(0, limit);

  return {
    days, from, to, totals, accounts, daily: [...daily.values()],
    top: {
      clicks: top("clicks", 15), referrers: top("referrers"), countries: top("countries"), devices: top("devices"),
      pages: top("pages"), filters: top("filters"), outbound: top("outbound"),
    },
  };
}

export async function pruneAnalytics(db: D1Database, now = Date.now()) {
  await db.batch([
    db.prepare("DELETE FROM analytics_visitors WHERE day < ?").bind(dayStr(new Date(now - 2 * 86400_000))),
    db.prepare("DELETE FROM analytics WHERE day < ?").bind(dayStr(new Date(now - KEEP_DAYS * 86400_000))),
  ]);
}

export async function isOwner(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'owner_user_id'").first<{ value: string }>();
  return !!row && row.value === userId;
}

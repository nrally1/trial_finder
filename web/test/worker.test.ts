import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { fakeAI, fakeD1, SoftPasskey } from "./fakes";

const ORIGIN = "https://trials.example.workers.dev";
const SNAPSHOT_URL = "https://snapshot.test/trials.json";
const snapshotText = readFileSync(new URL("../../data/snapshot/trials.json", import.meta.url), "utf8");

let env: Env & { DB: any };
let liveCalls: string[];

beforeEach(() => {
  liveCalls = [];
  env = { DB: fakeD1(), DATA_KEY: "test-key-not-secret", SNAPSHOT_URL } as any;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === SNAPSHOT_URL) return new Response(snapshotText);
    liveCalls.push(url);
    throw new Error("offline in tests");
  });
});
afterEach(() => vi.unstubAllGlobals());

function call(path: string, init: {
  method?: string; body?: unknown; cookie?: string; origin?: string | null; ip?: string; ua?: string; headers?: Record<string, string>;
} = {}) {
  const headers: Record<string, string> = {
    "CF-Connecting-IP": init.ip ?? "203.0.113.9",
    "User-Agent": init.ua ?? "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15",
    ...init.headers,
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.origin !== null) headers.Origin = init.origin ?? ORIGIN;
  if (init.cookie) headers.Cookie = init.cookie;
  const req = new Request(ORIGIN + path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers, body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return worker.fetch(req, env, {} as any);
}

const sessionCookie = (res: Response) => (res.headers.get("Set-Cookie") ?? "").split(";")[0];

async function signUp(name = "Sam") {
  const key = await new SoftPasskey().init();
  const opts = await (await call("/api/auth/register/options", { body: { name } })).json() as any;
  const res = await call("/api/auth/register/verify", { body: { challengeId: opts.challengeId, credential: await key.create(opts.publicKey, ORIGIN) } });
  expect(res.status).toBe(200);
  return { key, cookie: sessionCookie(res) };
}

describe("pages", () => {
  it("serves the app with strict security headers", async () => {
    const res = await call("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(await res.text()).toContain("Not medical advice");
    expect((await call("/privacy")).status).toBe(200);
  });
});

describe("search", () => {
  it("works signed out with the basic reader and falls back to the snapshot", async () => {
    const res = await call("/api/match", { body: { text: "I'm a 55 year old woman in Ohio with type 2 diabetes." } });
    const data = await res.json() as any;
    expect(res.status).toBe(200);
    expect(data.parser).toBe("rules");
    expect(data.source).toBe("snapshot");
    expect(data.results.length).toBeGreaterThan(0);
    expect(liveCalls[0]).toContain("clinicaltrials.gov");
    expect(liveCalls[0]).not.toContain("55"); // only condition and place go to the registry
  });

  it("stores nothing about a signed-out search", async () => {
    await call("/api/match", { body: { text: "asthma, 30, Texas" } });
    const tables = ["users", "sessions", "saved_searches", "credentials"];
    for (const t of tables) expect(env.DB.raw.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n).toBe(0);
    const usage = env.DB.raw.prepare("SELECT key FROM usage").all();
    expect(usage.map((r: any) => r.key).join()).not.toContain("203.0.113.9");
  });

  it("limits visitors per day", async () => {
    for (let i = 0; i < 40; i++) await call("/api/match", { body: { text: "asthma" } });
    const res = await call("/api/match", { body: { text: "asthma" } });
    expect(res.status).toBe(429);
    expect((await call("/api/match", { body: { text: "asthma" }, ip: "198.51.100.1" })).status).toBe(200);
  });

  it("rejects cross-site posts", async () => {
    expect((await call("/api/match", { body: { text: "asthma" }, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/api/match", { body: { text: "asthma" }, origin: null })).status).toBe(403);
  });

  it("accepts a corrected profile", async () => {
    const res = await call("/api/match", { body: { profile: { conditions: ["asthma"], age: 8, country: "canada" } } });
    const data = await res.json() as any;
    expect(data.parser).toBe("edited");
    expect(data.profile.country).toBe("Canada");
    expect(data.results[0].nct_id).toBe("NCT06785272");
  });
});

describe("accounts", () => {
  it("signs up, signs in and signs out with a passkey", async () => {
    const { key, cookie } = await signUp("Sam");
    const me = await (await call("/api/me", { cookie })).json() as any;
    expect(me.user.name).toBe("Sam");

    await call("/api/auth/logout", { body: {}, cookie });
    expect((await (await call("/api/me", { cookie })).json() as any).user).toBeNull();

    const opts = await (await call("/api/auth/login/options", { body: {} })).json() as any;
    const res = await call("/api/auth/login/verify", { body: { challengeId: opts.challengeId, credential: await key.get(opts.publicKey, ORIGIN) } });
    expect(res.status).toBe(200);
    expect((await (await call("/api/me", { cookie: sessionCookie(res) })).json() as any).user.name).toBe("Sam");
  });

  it("refuses a passkey made for another site", async () => {
    const key = await new SoftPasskey().init();
    const opts = await (await call("/api/auth/register/options", { body: { name: "Eve" } })).json() as any;
    const cred = await key.create(opts.publicKey, ORIGIN, { origin: "https://evil.example" });
    expect((await call("/api/auth/register/verify", { body: { challengeId: opts.challengeId, credential: cred } })).status).toBe(400);
  });

  it("refuses a challenge used twice and a forged signature", async () => {
    const { key } = await signUp();
    const opts = await (await call("/api/auth/login/options", { body: {} })).json() as any;
    const cred = await key.get(opts.publicKey, ORIGIN);
    expect((await call("/api/auth/login/verify", { body: { challengeId: opts.challengeId, credential: cred } })).status).toBe(200);
    expect((await call("/api/auth/login/verify", { body: { challengeId: opts.challengeId, credential: cred } })).status).toBe(400);

    const other = await new SoftPasskey().init();
    const opts2 = await (await call("/api/auth/login/options", { body: {} })).json() as any;
    const forged = await key.get(opts2.publicKey, ORIGIN, { key: other.keys.privateKey });
    expect((await call("/api/auth/login/verify", { body: { challengeId: opts2.challengeId, credential: forged } })).status).toBe(400);
  });

  it("refuses a signature counter that goes backwards", async () => {
    const { key } = await signUp();
    const o1 = await (await call("/api/auth/login/options", { body: {} })).json() as any;
    await call("/api/auth/login/verify", { body: { challengeId: o1.challengeId, credential: await key.get(o1.publicKey, ORIGIN, { counter: 5 }) } });
    const o2 = await (await call("/api/auth/login/options", { body: {} })).json() as any;
    const res = await call("/api/auth/login/verify", { body: { challengeId: o2.challengeId, credential: await key.get(o2.publicKey, ORIGIN, { counter: 3 }) } });
    expect(res.status).toBe(400);
  });

  it("uses the AI reader for signed-in users and caps it", async () => {
    const ai = fakeAI({ conditions: ["breast cancer"], age: 50, sex: "female", pregnant: null, healthy_volunteer: false, city: null, state: null, country: "México", other_terms: [] });
    env.AI = ai as any;
    const { cookie } = await signUp();
    const data = await (await call("/api/match", { body: { text: "Mi esposa tiene cáncer de mama, 50 años" }, cookie })).json() as any;
    expect(data.parser).toBe("ai");
    expect(data.profile.conditions).toEqual(["breast cancer"]);
    expect(data.profile.age).toBe(50);

    env.DB.raw.prepare("UPDATE usage SET n = 999999 WHERE key = 'ai:neurons'").run();
    const capped = await (await call("/api/match", { body: { text: "asthma, 40" }, cookie })).json() as any;
    expect(capped.parser).toBe("rules");
    expect(capped.ai_note).toContain("used up");
    expect(ai.calls.length).toBe(1);
  });

  it("searches for conditions outside the word lists instead of swapping in another", async () => {
    env.AI = fakeAI({ conditions: ["Scoliosis"], age: 96, sex: "male", pregnant: null, healthy_volunteer: false, city: null, state: null, country: null, other_terms: [] }) as any;
    const { cookie } = await signUp();
    const data = await (await call("/api/match", { body: { text: "96 year old male with scoliosis" }, cookie })).json() as any;
    expect(data.profile.conditions).toEqual(["scoliosis"]);
    expect(decodeURIComponent(liveCalls[0])).toContain('query.cond="scoliosis"');
    const plain = await (await call("/api/match", { body: { text: "96 year old male with scoliosis" } })).json() as any;
    expect(plain.profile.conditions).toEqual(["scoliosis"]);
  });

  it("falls back to the basic reader when AI fails", async () => {
    env.AI = fakeAI(new Error("quota")) as any;
    const { cookie } = await signUp();
    const data = await (await call("/api/match", { body: { text: "asthma, 40, Texas" }, cookie })).json() as any;
    expect(data.parser).toBe("rules");
    expect(data.results.length).toBeGreaterThan(0);
  });

  it("saves searches only when asked, encrypted, and deletes everything with the account", async () => {
    const { cookie } = await signUp();
    const text = "I'm 70 with heart failure in Texas";
    await call("/api/match", { body: { text }, cookie });
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM saved_searches").get().n).toBe(0);

    await call("/api/match", { body: { text, save: true }, cookie });
    const row = env.DB.raw.prepare("SELECT data FROM saved_searches").get();
    expect(row.data).not.toContain("heart");
    const saved = await (await call("/api/saved", { cookie })).json() as any;
    expect(saved.items[0].text).toBe(text);

    const other = await signUp("Other");
    expect((await (await call("/api/saved", { cookie: other.cookie })).json() as any).items).toEqual([]);
    expect((await call(`/api/saved/${saved.items[0].id}`, { method: "DELETE", cookie: other.cookie })).status).toBe(200);
    expect((await (await call("/api/saved", { cookie })).json() as any).items.length).toBe(1); // other user can't delete it

    expect((await call("/api/me", { method: "DELETE", cookie })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM saved_searches").get().n).toBe(0);
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM credentials").get().n).toBe(1); // the other account's passkey
    expect(env.DB.raw.prepare("SELECT name FROM users").all().map((r: any) => r.name)).toEqual(["Other"]);
  });

  it("keeps health details encrypted and flags trials they may rule out, without hiding any", async () => {
    const { cookie } = await signUp();
    const put = (body: unknown, c = cookie) => call("/api/health-profile", { method: "PUT", body, cookie: c });
    const res = await put({ birth_year: 1955, sex: "female", flags: ["kidney", "smoker", "not-a-real-item"], medications: "warfarin, metformin", extra: "dropped" });
    expect(res.status).toBe(200);
    const saved = (await res.json() as any).health;
    expect(saved.flags).toEqual(["kidney", "smoker"]);
    expect(saved.medications).toEqual(["warfarin", "metformin"]);
    expect(saved.extra).toBeUndefined();
    const row = env.DB.raw.prepare("SELECT data FROM health_profiles").get();
    expect(row.data).not.toMatch(/warfarin|kidney/);

    const text = "Heart failure in Texas";
    const plain = await (await call("/api/match", { body: { text }, cookie })).json() as any;
    const used = await (await call("/api/match", { body: { text, use_health: true }, cookie })).json() as any;
    expect(plain.used_health).toBe(false);
    expect(used.used_health).toBe(true);
    expect(used.results.length).toBe(plain.results.length); // flagged trials are still shown
    expect(plain.results.every((r: any) => r.flags === 0)).toBe(true);
    const flagged = used.results.filter((r: any) => r.flags > 0);
    expect(flagged.length).toBeGreaterThan(0);
    for (const r of flagged) {
      expect(r.verdict).not.toBe("likely");
      expect(r.checks.some((c: any) => c.status === "flag" && c.reason.includes("Ask the study team"))).toBe(true);
    }
    expect(used.results.findIndex((r: any) => r.flags > 0)).toBeGreaterThanOrEqual(used.results.findIndex((r: any) => r.flags === 0));

    const other = await signUp("Other");
    expect((await (await call("/api/health-profile", { cookie: other.cookie })).json() as any).health).toBeNull();
    const otherSearch = await (await call("/api/match", { body: { text, use_health: true }, cookie: other.cookie })).json() as any;
    expect(otherSearch.used_health).toBe(false);
    expect((await call("/api/health-profile", { method: "PUT", body: {} })).status).toBe(401);

    expect((await put({})).status).toBe(200); // saving nothing deletes the row
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM health_profiles").get().n).toBe(0);
    await put({ flags: ["kidney"] });
    expect((await call("/api/me", { method: "DELETE", cookie })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM health_profiles").get().n).toBe(0);
  });

  it("needs a session for account pages", async () => {
    expect((await call("/api/saved")).status).toBe(401);
    expect((await call("/api/me", { method: "DELETE" })).status).toBe(401);
  });
});

describe("analytics", () => {
  const rows = () => env.DB.raw.prepare("SELECT event, label, n FROM analytics ORDER BY event, label").all()
    .map((r: any) => `${r.event}|${r.label}|${r.n}`);

  it("counts visitors once a day without keeping IP addresses, and ignores bots and opt-outs", async () => {
    const view = { type: "pageview", path: "/", ref: "https://www.linkedin.com/feed/" };
    for (let i = 0; i < 3; i++) expect((await call("/api/event", { body: view })).status).toBe(204);
    await call("/api/event", { body: { ...view, ref: "" }, ip: "198.51.100.7", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148" });
    await call("/api/event", { body: view, ua: "Googlebot/2.1 (+http://www.google.com/bot.html)" });
    await call("/api/event", { body: view, ip: "198.51.100.8", headers: { "Sec-GPC": "1" } });
    await call("/api/event", { body: view, ip: "198.51.100.9", headers: { DNT: "1" } });
    expect(rows()).toEqual([
      "country|unknown|2", "device|desktop|1", "device|mobile|1",
      "pageview|/|4", "referrer|direct|1", "referrer|linkedin.com|1", "visitor||2",
    ]);
    const stored = JSON.stringify(env.DB.raw.prepare("SELECT * FROM analytics_visitors").all()) + JSON.stringify(rows());
    expect(stored).not.toContain("203.0.113.9");
    expect(stored).not.toContain("198.51.100.7");
  });

  it("counts only known clicks, and needs the request to come from the site", async () => {
    await call("/api/event", { body: { type: "click", name: "filter", label: "Likely" } });
    await call("/api/event", { body: { type: "click", name: "outbound", label: "clinicaltrials.gov" } });
    await call("/api/event", { body: { type: "click", name: "made_up" } });
    expect((await call("/api/event", { body: { type: "click", name: "filter" }, origin: "https://evil.example" })).status).toBe(403);
    expect(rows()).toEqual(["click|filter|1", "click|outbound|1", "click:filter|likely|1", "click:outbound|clinicaltrials.gov|1"]);
  });

  it("counts searches and sign-ups on the server and shows them only to the owner", async () => {
    await call("/api/match", { body: { text: "asthma, 30, Texas" } });
    await call("/api/event", { body: { type: "pageview", path: "/" } });
    const owner = await signUp("Owner");
    const other = await signUp("Someone");

    expect((await call("/api/admin/stats")).status).toBe(401);
    expect((await call("/api/admin/stats", { cookie: owner.cookie })).status).toBe(403);

    const id = env.DB.raw.prepare("SELECT id FROM users WHERE name = 'Owner'").get().id;
    env.DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('owner_user_id', ?)").run(id);
    expect((await call("/api/admin/stats", { cookie: other.cookie })).status).toBe(403);

    const res = await call("/api/admin/stats?days=7", { cookie: owner.cookie });
    expect(res.status).toBe(200);
    const s = await res.json() as any;
    expect(s.days).toBe(7);
    expect(s.daily).toHaveLength(7);
    expect(s.totals).toMatchObject({ visitors: 1, pageviews: 1, searches: 1, signups: 2 });
    expect(s.accounts).toBe(2);
    expect(s.daily.at(-1)).toMatchObject({ visitors: 1, pageviews: 1, searches: 1, signups: 2 });
    expect((await call("/admin")).status).toBe(200);
  });
});

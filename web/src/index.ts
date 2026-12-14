/**
 * Trial Finder on Cloudflare: one Worker serves the pages and the JSON API.
 * D1 holds accounts (passkeys only), sessions, opt-in encrypted saved searches, daily
 * usage counters and cookie-free daily analytics totals. Workers AI reads descriptions for signed-in users; everyone
 * else, and everyone once the free AI budget is used up, gets the rule-based reader.
 *
 * This file only routes. The handlers live in routes/, shared helpers in http.ts and session.ts.
 */
import { isOwner, pruneAnalytics, stats } from "./analytics";
import type { Env } from "./env";
import { HttpError, SECURITY_HEADERS, json, page } from "./http";
import { prune } from "./limits";
import { deleteAccount, deleteHealth, deleteSaved, getHealth, listSaved, me, putHealth } from "./routes/account";
import { loginOptions, loginVerify, logout, registerOptions, registerVerify } from "./routes/auth";
import { handleEvent } from "./routes/events";
import { handleMatch } from "./routes/search";
import { currentUser } from "./session";
import INDEX_HTML from "../public/index.html";
import PRIVACY_HTML from "../public/privacy.html";
import ADMIN_HTML from "../public/admin.html";
import STYLES from "../public/styles.css";
import APP_JS from "../dist/app.js.txt";
import TRACK_JS from "../dist/track.js.txt";
import ADMIN_JS from "../dist/admin.js.txt";

export type { Env } from "./env";

const HTML = "text/html; charset=utf-8";
const JS = "text/javascript; charset=utf-8";

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = req.method;

  if (method === "GET" || method === "HEAD") {
    if (path === "/") return page(INDEX_HTML, HTML);
    if (path === "/privacy") return page(PRIVACY_HTML, HTML);
    if (path === "/app.js") return page(APP_JS, JS);
    if (path === "/track.js") return page(TRACK_JS, JS);
    if (path === "/admin") return page(ADMIN_HTML, HTML, "no-store");
    if (path === "/admin.js") return page(ADMIN_JS, JS);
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
    case "POST /api/auth/logout": return logout(req, env);
    case "GET /api/me": return me(env, user);
    case "GET /api/saved": return listSaved(env, needUser());
    case "GET /api/health-profile": return getHealth(env, needUser());
    case "PUT /api/health-profile": return putHealth(req, env, needUser());
    case "DELETE /api/health-profile": return deleteHealth(env, needUser());
    case "DELETE /api/me": return deleteAccount(env, needUser());
  }
  const m = path.match(/^\/api\/saved\/([\w-]{8,40})$/);
  if (m && method === "DELETE") return deleteSaved(env, needUser(), m[1]);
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

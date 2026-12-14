/** POST /api/event: page views and clicks from the browser. Only daily totals are kept; see analytics.ts. */
import { isBot, recordClick, recordPageview } from "../analytics";
import { hmac } from "../crypto";
import type { Env } from "../env";
import { SECURITY_HEADERS, body } from "../http";
import { LIMITS, take } from "../limits";
import { visitorKey } from "../session";

export async function handleEvent(req: Request, env: Env) {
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

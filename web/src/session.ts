/** Session cookies (stored only as hashes) and the keyed visitor id used for rate limits. */
import { hmac, randomToken, sha256b64 } from "./crypto";
import type { Env, User } from "./env";
import { cookie } from "./http";

export const SESSION_COOKIE = "__Host-tf_session";
const SESSION_DAYS = 30;

export const clearCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export async function currentUser(req: Request, env: Env): Promise<User | null> {
  const token = cookie(req, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    "SELECT u.id, u.name, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  ).bind(await sha256b64(token), Date.now()).first<User>();
}

/** Creates a session and returns the Set-Cookie value for it. */
export async function startSession(env: Env, userId: string): Promise<string> {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256b64(token), userId, Date.now() + SESSION_DAYS * 86400_000).run();
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

export async function endSession(req: Request, env: Env): Promise<void> {
  const token = cookie(req, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256b64(token)).run();
}

/** A keyed hash of the visitor's IP, so limits work without storing the IP itself. */
export async function visitorKey(req: Request, env: Env): Promise<string> {
  const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
  return (await hmac(env.DATA_KEY, "ip:" + ip)).slice(0, 22);
}

/**
 * Passkey sign-up and sign-in. Each ceremony is two calls: options (a one-time challenge
 * stored for five minutes) and verify (checked by webauthn.ts, then a session is started).
 */
import { safeTrack } from "../analytics";
import { b64url, randomBytes, randomToken } from "../crypto";
import type { Env } from "../env";
import { HttpError, body, json } from "../http";
import { LIMITS, take } from "../limits";
import { clearCookie, endSession, startSession, visitorKey } from "../session";
import { ALGS, type AssertionResponse, type RegistrationResponse, verifyAssertion, verifyRegistration } from "../webauthn";

function hostInfo(req: Request) {
  const url = new URL(req.url);
  return { origin: url.origin, rpId: url.hostname };
}

async function newChallenge(env: Env, purpose: string, userId: string | null = null, name: string | null = null) {
  const id = randomToken(16), challenge = randomToken(32);
  await env.DB.prepare("INSERT INTO challenges (id, challenge, purpose, user_id, name, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, challenge, purpose, userId, name, Date.now() + 5 * 60_000).run();
  return { id, challenge };
}

/** Deletes the challenge as it reads it, so each one can be used only once. */
async function consumeChallenge(env: Env, id: unknown, purpose: string) {
  if (typeof id !== "string") throw new HttpError(400, "Missing challenge.");
  const row = await env.DB.prepare("DELETE FROM challenges WHERE id = ? RETURNING challenge, purpose, user_id, name, expires_at")
    .bind(id).first<{ challenge: string; purpose: string; user_id: string | null; name: string | null; expires_at: number }>();
  if (!row || row.purpose !== purpose || row.expires_at < Date.now()) throw new HttpError(400, "That sign-in attempt expired. Please try again.");
  return row;
}

export async function registerOptions(req: Request, env: Env) {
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

export async function registerVerify(req: Request, env: Env) {
  const b = await body<{ challengeId?: unknown; credential?: unknown }>(req);
  const ch = await consumeChallenge(env, b.challengeId, "register");
  const { origin, rpId } = hostInfo(req);
  let cred;
  try { cred = await verifyRegistration(b.credential as RegistrationResponse, { challenge: ch.challenge, origin, rpId }); }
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

export async function loginOptions(req: Request, env: Env) {
  const { id, challenge } = await newChallenge(env, "login");
  return json({ challengeId: id, publicKey: { challenge, rpId: hostInfo(req).rpId, userVerification: "preferred", timeout: 120_000, allowCredentials: [] } });
}

export async function loginVerify(req: Request, env: Env) {
  const b = await body<{ challengeId?: unknown; credential?: Partial<AssertionResponse> }>(req);
  const ch = await consumeChallenge(env, b.challengeId, "login");
  const credId = typeof b.credential?.id === "string" ? b.credential.id : "";
  const stored = await env.DB.prepare("SELECT user_id, public_key, counter FROM credentials WHERE id = ?")
    .bind(credId).first<{ user_id: string; public_key: string; counter: number }>();
  if (!stored) throw new HttpError(400, "That passkey isn't registered here.");
  const { origin, rpId } = hostInfo(req);
  let counter: number;
  try {
    const handle = b.credential?.response?.userHandle;
    if (handle && handle !== stored.user_id) throw new Error("user mismatch");
    ({ counter } = await verifyAssertion(b.credential as AssertionResponse, { challenge: ch.challenge, origin, rpId }, { publicKey: stored.public_key, counter: stored.counter }));
  } catch { throw new HttpError(400, "We couldn't verify that passkey."); }
  await env.DB.prepare("UPDATE credentials SET counter = ? WHERE id = ?").bind(counter, credId).run();
  const user = await env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(stored.user_id).first<{ name: string }>();
  await safeTrack(env.DB, "signin");
  return json({ user }, 200, { "Set-Cookie": await startSession(env, stored.user_id) });
}

export async function logout(req: Request, env: Env) {
  await endSession(req, env);
  return json({ ok: true }, 200, { "Set-Cookie": clearCookie });
}

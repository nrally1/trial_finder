/** The signed-in user's own data: profile summary, health details, saved searches and account deletion. */
import { open, seal } from "../crypto";
import type { Env, User } from "../env";
import { HEALTH_ITEMS, cleanHealth, isEmptyHealth, type HealthProfile } from "../health";
import { body, json } from "../http";
import { LIMITS, used } from "../limits";
import { safeTrack } from "../analytics";
import { clearCookie } from "../session";

export async function me(env: Env, user: User | null) {
  if (!user) return json({ user: null, limits: { searches: LIMITS.searchPerVisitor, ai: 0 } });
  return json({
    user: { name: user.name, created_at: user.created_at },
    limits: { searches: LIMITS.searchPerUser, ai: LIMITS.aiPerUser },
    used: { searches: await used(env.DB, `search:user:${user.id}`), ai: await used(env.DB, `ai:user:${user.id}`) },
  });
}

// ---------------------------------------------------------------- health details

export async function loadHealth(env: Env, user: User): Promise<HealthProfile | null> {
  const row = await env.DB.prepare("SELECT iv, data FROM health_profiles WHERE user_id = ?").bind(user.id).first<{ iv: string; data: string }>();
  if (!row) return null;
  try { return cleanHealth(await open(env.DATA_KEY, row, user.id)); } catch { return null; }
}

export async function getHealth(env: Env, user: User) {
  const row = await env.DB.prepare("SELECT updated_at FROM health_profiles WHERE user_id = ?").bind(user.id).first<{ updated_at: number }>();
  return json({
    health: await loadHealth(env, user), updated_at: row?.updated_at ?? null,
    items: HEALTH_ITEMS.map(({ id, label }) => ({ id, label })),
  });
}

export async function putHealth(req: Request, env: Env, user: User) {
  const health = cleanHealth(await body(req));
  if (isEmptyHealth(health)) return deleteHealth(env, user);
  const sealed = await seal(env.DATA_KEY, health, user.id);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO health_profiles (user_id, iv, data, updated_at) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(user_id) DO UPDATE SET iv = excluded.iv, data = excluded.data, updated_at = excluded.updated_at",
  ).bind(user.id, sealed.iv, sealed.data, now).run();
  await safeTrack(env.DB, "health_save");
  return json({ health, updated_at: now });
}

export async function deleteHealth(env: Env, user: User) {
  await env.DB.prepare("DELETE FROM health_profiles WHERE user_id = ?").bind(user.id).run();
  return json({ health: null, updated_at: null });
}

// ---------------------------------------------------------------- saved searches

export async function listSaved(env: Env, user: User) {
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

export async function deleteSaved(env: Env, user: User, id: string) {
  await env.DB.prepare("DELETE FROM saved_searches WHERE id = ? AND user_id = ?").bind(id, user.id).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------- account

export async function deleteAccount(env: Env, user: User) {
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

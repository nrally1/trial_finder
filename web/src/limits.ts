/** Daily counters in D1, used for per-account and per-visitor rate limits and the
 *  shared free AI budget. Rows older than a few days are pruned. */

export const LIMITS = {
  searchPerVisitor: 40,   // signed out, per IP (stored as a keyed hash)
  searchPerUser: 100,     // signed in, per account
  aiPerUser: 25,          // AI reads of a description, per account
  aiNeuronsPerDay: 8000,  // Workers AI free allowance is 10,000 neurons a day; stay under it
  signupsPerVisitor: 5,
  savedPerUser: 50,
  eventsPerVisitor: 400,  // analytics page views and clicks, per IP a day
};

export const today = () => new Date().toISOString().slice(0, 10);

export async function used(db: D1Database, key: string): Promise<number> {
  const row = await db.prepare("SELECT n FROM usage WHERE key = ? AND day = ?").bind(key, today()).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function add(db: D1Database, key: string, amount = 1): Promise<number> {
  const row = await db.prepare(
    "INSERT INTO usage (key, day, n) VALUES (?1, ?2, ?3) ON CONFLICT(key, day) DO UPDATE SET n = n + ?3 RETURNING n",
  ).bind(key, today(), Math.max(0, Math.round(amount))).first<{ n: number }>();
  return row?.n ?? amount;
}

/** Counts one use and says whether it was within the limit. */
export async function take(db: D1Database, key: string, limit: number): Promise<boolean> {
  return (await add(db, key)) <= limit;
}

export async function prune(db: D1Database) {
  const cutoff = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM usage WHERE day < ?").bind(cutoff),
    db.prepare("DELETE FROM challenges WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
  ]);
}

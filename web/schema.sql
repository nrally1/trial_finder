-- Trial Finder database (Cloudflare D1). No patient descriptions are stored unless a
-- signed-in user ticks "save this search", and then only encrypted (AES-GCM). Health
-- details are stored only if a signed-in user adds them, also encrypted.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,            -- random, also the passkey user handle
  name TEXT NOT NULL,             -- display name the user picked; no email is collected
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY,            -- passkey credential id (base64url)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,       -- COSE public key (base64url); no secret is ever stored
  counter INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS credentials_user ON credentials(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,    -- SHA-256 of the cookie value
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL,          -- 'register' or 'login'
  user_id TEXT,                   -- new user id, for sign-up
  name TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_searches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  iv TEXT NOT NULL,
  data TEXT NOT NULL,             -- encrypted {text, profile, label}
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS saved_user ON saved_searches(user_id, created_at);

CREATE TABLE IF NOT EXISTS health_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  iv TEXT NOT NULL,
  data TEXT NOT NULL,             -- encrypted health details the user chose to add
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage (
  key TEXT NOT NULL,              -- e.g. 'search:ip:<keyed hash>', 'ai:user:<id>', 'ai:neurons'
  day TEXT NOT NULL,              -- UTC date
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, day)
);

-- Cookie-free analytics: daily totals only. No IP, cookie, search text or account id.
CREATE TABLE IF NOT EXISTS analytics (
  day TEXT NOT NULL,              -- UTC date
  event TEXT NOT NULL,            -- 'visitor', 'pageview', 'click', 'search', 'signup', ...
  label TEXT NOT NULL DEFAULT '', -- e.g. the page, button, referring site or country
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, label)
);

-- Counts each visitor once a day. The hash is keyed, changes every day and is deleted
-- after two days, so nobody can be followed across days.
CREATE TABLE IF NOT EXISTS analytics_visitors (
  day TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (day, hash)
);

-- Site settings, such as which account owns the analytics dashboard:
--   INSERT OR REPLACE INTO settings (key, value) VALUES ('owner_user_id', '<users.id>');
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

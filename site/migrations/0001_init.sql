-- People. One kind of account: anyone who signs in can also publish.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT '',
  -- Set only for accounts made with an email and password.
  email TEXT,
  password TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX users_email ON users (email) WHERE email IS NOT NULL;

-- A Twitch, Google or Kick login that opens an account. An account may have several.
CREATE TABLE identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_user ON identities (user_id);

-- Only the hash of a session token is kept, so a copy of this table signs nobody in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- Failed password attempts, to slow down guessing.
CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE packs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  canvas_w INTEGER NOT NULL,
  canvas_h INTEGER NOT NULL,
  -- JSON: the names of the scenes it adds.
  scenes TEXT NOT NULL,
  -- JSON: the web hosts its browser sources open, for whoever reviews it.
  hosts TEXT NOT NULL,
  files INTEGER NOT NULL,
  has_transition INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL,
  preview_type TEXT NOT NULL,
  -- pending | approved | rejected
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT NOT NULL DEFAULT '',
  downloads INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER
);
CREATE INDEX packs_listing ON packs (status, created_at);
CREATE INDEX packs_owner ON packs (owner_id);

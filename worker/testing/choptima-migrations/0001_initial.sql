-- Accounts, sessions, sign-in transactions, and synced record versions.
-- Applied with: npx wrangler d1 migrations apply barefoot-choptima --remote
-- A released migration is never edited. A later change adds the next numbered file.
-- Times are milliseconds since the Unix epoch.

-- An account holds no name, email address, or profile. It is only the anchor that linked
-- sign-in identities, sessions, and synced records point to.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- One row per linked sign-in identity: the provider and the provider's stable subject ID.
CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE UNIQUE INDEX identities_user_provider ON identities (user_id, provider);

-- Opaque session tokens. Only the SHA-256 hash of a token is stored.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  client TEXT NOT NULL CHECK (client IN ('web')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- A sign-in in progress, between the redirect to the provider and its callback. Single use,
-- bound to the browser by a cookie whose value is stored only as a hash.
CREATE TABLE oauth_transactions (
  id_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
  state TEXT NOT NULL,
  nonce TEXT NOT NULL,
  code_verifier TEXT,
  -- Set when a signed-in session started a link. Ending that session cancels the link.
  link_session_id TEXT REFERENCES sessions (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

-- Every version of a synced record that a device has pushed. The server keeps versions and
-- decides nothing about them: which version wins is the sync merge rules' job, designed once
-- the phase 2 record types are fixed. seq is the pull cursor.
CREATE TABLE record_versions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  record_id TEXT NOT NULL,
  hlc TEXT NOT NULL,
  device_id TEXT NOT NULL,
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
  body TEXT,
  received_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, record_id, hlc, device_id)
);
CREATE INDEX record_versions_user_seq ON record_versions (user_id, seq);

-- Barefoot Blender's sync table, in the database all three Barefoot apps share (barefoot-choptima).
-- Applied with: npx wrangler d1 migrations apply barefoot-choptima --remote
-- A released migration is never edited. A later change adds the next numbered file.
--
-- Barefoot-Choptima's repository owns users, identities, sessions and oauth_transactions. Nothing here
-- may create or alter them, or touch another app's sync table. wrangler.jsonc keeps this repository's
-- migration history in its own table (migrations_table), so the two histories never mix.

-- Every version of a synced record that a device has pushed: the columns of Choptima's record_versions
-- without `parent`, because no record here belongs to another. The server keeps versions and decides
-- nothing about them. seq is the pull cursor. Times are milliseconds since the Unix epoch.
CREATE TABLE blender_versions (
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
CREATE INDEX blender_versions_user_seq ON blender_versions (user_id, seq);

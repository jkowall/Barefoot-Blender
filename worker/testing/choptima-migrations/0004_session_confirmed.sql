-- When the person last proved, by signing in again with a linked provider, that the account is theirs.
-- Null until they do: until then the sign-in itself, created_at, is the proof. Choptima's Worker asks for
-- a recent one before it links a sign-in method or deletes the account (worker/auth.ts). Blender's and
-- Planner's Workers can use it the same way.
ALTER TABLE sessions ADD COLUMN confirmed_at INTEGER;
-- Set when a session asked its person to sign in again. Not link_session_id: a Worker that does not know
-- this column, as the one before it during a deploy, then takes the sign-in for an ordinary one and links
-- nothing.
ALTER TABLE oauth_transactions ADD COLUMN confirm_session_id TEXT REFERENCES sessions (id) ON DELETE CASCADE;

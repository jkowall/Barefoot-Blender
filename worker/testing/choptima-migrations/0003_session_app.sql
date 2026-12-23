-- The Barefoot app a session belongs to: 'choptima', 'blender', or 'planner'. The three share this table.
-- Null for a session stored without naming its app: every one from before this column, and those of a
-- Worker that does not name itself yet. The app that session is next used in then names itself
-- (worker/sessions.ts), so nobody is signed out and no session is counted as the wrong app's.
ALTER TABLE sessions ADD COLUMN app TEXT;

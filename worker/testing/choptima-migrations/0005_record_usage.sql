-- How much of record_versions each account takes up, so that a push can be refused past the limit
-- without counting everything the account holds (worker/sync.ts). For each version: its body in bytes,
-- and 512 for the rest of its row and its index entries. Counts Choptima's records only: each Barefoot
-- app keeps its own count beside its own table.
--
-- A push that may not go in sets bytes to -1, which the CHECK refuses, so the whole push rolls back. The
-- Worker knows the refusal by the constraint's name. `previous` is what bytes was before the push.
--
-- It starts empty: the Worker counts all that an account holds at the first push it takes for it. The
-- Worker before it, which stores without counting, can still be live after this migration. One that is
-- live again after a rollback can leave a count wrong, so the Worker counts again before it refuses.
CREATE TABLE record_usage (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  bytes INTEGER NOT NULL CONSTRAINT account_storage_limit CHECK (bytes >= 0),
  previous INTEGER NOT NULL DEFAULT 0
);

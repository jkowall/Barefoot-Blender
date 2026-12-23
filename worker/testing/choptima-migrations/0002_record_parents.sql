-- The record an event belongs to: a run event's run, a cell event's cell. Null for every other kind.
-- With it a deletion takes the events of the deleted run or cell off the server, and none is stored
-- for it again (documentation/sync.md section 5.5).
ALTER TABLE record_versions ADD COLUMN parent TEXT;
CREATE INDEX record_versions_parent ON record_versions (user_id, kind, parent) WHERE parent IS NOT NULL;

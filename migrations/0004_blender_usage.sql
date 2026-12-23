-- How much each account keeps in blender_versions, so a push can be checked against the limit in
-- worker/sync.ts without reading everything the account holds. The two triggers keep it, whatever
-- statement stores or deletes a version. A row's size is its texts in bytes, plus 100 for the rest of it.
CREATE TABLE blender_usage (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  bytes INTEGER NOT NULL
);

INSERT INTO blender_usage (user_id, bytes)
SELECT user_id, SUM(100 + LENGTH(CAST(record_id || hlc || device_id || COALESCE(body, '') AS BLOB))) FROM blender_versions GROUP BY user_id;

CREATE TRIGGER blender_versions_stored AFTER INSERT ON blender_versions
BEGIN
  INSERT INTO blender_usage (user_id, bytes)
  VALUES (NEW.user_id, 100 + LENGTH(CAST(NEW.record_id || NEW.hlc || NEW.device_id || COALESCE(NEW.body, '') AS BLOB)))
  ON CONFLICT (user_id) DO UPDATE SET bytes = bytes + excluded.bytes;
END;

CREATE TRIGGER blender_versions_deleted AFTER DELETE ON blender_versions
BEGIN
  UPDATE blender_usage SET bytes = bytes - 100 - LENGTH(CAST(OLD.record_id || OLD.hlc || OLD.device_id || COALESCE(OLD.body, '') AS BLOB))
  WHERE user_id = OLD.user_id;
END;

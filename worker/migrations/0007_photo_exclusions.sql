-- Active "not a meal" exclusions. Un-exclude deletes the row so a later scan is not blocked.
CREATE TABLE photo_exclusions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  content_sha256 TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, photo_id)
);
CREATE INDEX idx_photo_exclusions_sha ON photo_exclusions(user_id, content_sha256);

INSERT INTO photo_exclusions (user_id, photo_id, content_sha256, reason, created_at)
SELECT user_id, id, content_sha256, 'not_meal', updated_at
FROM photos
WHERE status = 'excluded' AND deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM photo_exclusions e WHERE e.photo_id = photos.id);

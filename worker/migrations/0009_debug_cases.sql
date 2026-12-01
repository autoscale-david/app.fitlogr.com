-- Temporary debug uploads. Resized JPEGs live in D1 (there is no R2 binding).
-- Expired rows are purged on the next debug write. Account delete removes them too.
CREATE TABLE debug_cases (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL,
  local_date TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'day', 'event')),
  reference TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  photo_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_debug_cases_user_created ON debug_cases(user_id, created_at);
CREATE INDEX idx_debug_cases_expires ON debug_cases(expires_at);

CREATE TABLE debug_case_photos (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES debug_cases(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  asset_id TEXT,
  photo_id TEXT,
  filename TEXT,
  content_type TEXT NOT NULL DEFAULT 'image/jpeg',
  byte_size INTEGER NOT NULL,
  metadata_json TEXT,
  image_base64 TEXT NOT NULL
);
CREATE INDEX idx_debug_case_photos_case ON debug_case_photos(case_id, sort_order);

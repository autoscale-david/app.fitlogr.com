-- User corrections for a photo the model got wrong. No image bytes.
-- photo_id is optional: a report can be saved before the photo has a server id.
CREATE TABLE photo_error_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  local_asset_id TEXT NOT NULL,
  photo_id TEXT,
  capture_date TEXT NOT NULL,
  expected_category TEXT NOT NULL CHECK (expected_category IN ('meal', 'workout', 'none')),
  expected_label TEXT NOT NULL DEFAULT '',
  expected_calories_kcal REAL,
  expected_protein_g REAL,
  expected_carbs_g REAL,
  expected_fat_g REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_photo_error_reports_user_date ON photo_error_reports(user_id, capture_date);
CREATE INDEX idx_photo_error_reports_asset ON photo_error_reports(user_id, local_asset_id);

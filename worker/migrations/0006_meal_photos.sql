-- Several photos can belong to one meal. meals.photo_id stays the primary photo.
CREATE TABLE meal_photos (
  meal_id TEXT NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL UNIQUE REFERENCES photos(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (meal_id, photo_id)
);
CREATE INDEX idx_meal_photos_meal ON meal_photos(meal_id, sort_order);

INSERT INTO meal_photos (meal_id, photo_id, sort_order, created_at)
SELECT id, photo_id, 0, created_at FROM meals
WHERE photo_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM meal_photos WHERE meal_photos.photo_id = meals.photo_id);

CREATE TABLE reading_index (
  track TEXT NOT NULL,
  normalized TEXT NOT NULL,
  character_id INTEGER NOT NULL,
  PRIMARY KEY (track, normalized, character_id),
  FOREIGN KEY (character_id, track) REFERENCES character_tracks(character_id, track) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX idx_reading_index_normalized ON reading_index(normalized, character_id);
CREATE INDEX idx_reading_index_character ON reading_index(character_id, track);

-- Expand the source readings once on backfill and maintain them through reseeds.
CREATE VIEW normalized_character_readings AS
WITH readings AS (
  SELECT ct.character_id, ct.track, trim(part.value) AS reading
  FROM character_tracks ct, json_each(
    '[' || CASE ct.track
      WHEN 'kr' THEN replace(replace(json_quote(ct.kr_reading), ',', '","'), '/', '","')
      WHEN 'jp' THEN replace(json_quote(COALESCE(ct.jp_on, '') || '・' || COALESCE(ct.jp_kun, '')), '・', '","')
      WHEN 'cn' THEN replace(json_quote(lower(ct.cn_pinyin)), ',', '","')
    END || ']'
  ) part
  WHERE part.value IS NOT NULL
)
SELECT character_id, track, CASE track
  WHEN 'kr' THEN json_extract('[' || replace(json_quote(reading), ' ', '","') || ']', '$[#-1]')
  WHEN 'jp' THEN trim(reading, '-')
  WHEN 'cn' THEN
    replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(reading, 'ā', 'a'), 'á', 'a'), 'ǎ', 'a'), 'à', 'a'), 'ē', 'e'), 'é', 'e'), 'ě', 'e'), 'è', 'e'), 'ī', 'i'), 'í', 'i'), 'ǐ', 'i'), 'ì', 'i'), 'ō', 'o'), 'ó', 'o'), 'ǒ', 'o'), 'ò', 'o'), 'ū', 'u'), 'ú', 'u'), 'ǔ', 'u'), 'ù', 'u'), 'ü', 'v'), 'ǖ', 'v'), 'ǘ', 'v'), 'ǚ', 'v'), 'ǜ', 'v')
END AS normalized
FROM readings
UNION ALL
SELECT character_id, track, trim(kr_reading)
FROM character_tracks WHERE track = 'kr' AND kr_reading IS NOT NULL;

INSERT OR IGNORE INTO reading_index (character_id, track, normalized)
SELECT character_id, track, normalized FROM normalized_character_readings WHERE normalized <> '';

CREATE TRIGGER reading_index_after_insert AFTER INSERT ON character_tracks BEGIN
  INSERT OR IGNORE INTO reading_index (character_id, track, normalized)
  SELECT character_id, track, normalized FROM normalized_character_readings
  WHERE character_id = NEW.character_id AND track = NEW.track AND normalized <> '';
END;

CREATE TRIGGER reading_index_after_update AFTER UPDATE OF kr_reading, jp_on, jp_kun, cn_pinyin ON character_tracks
WHEN OLD.kr_reading IS NOT NEW.kr_reading OR OLD.jp_on IS NOT NEW.jp_on
  OR OLD.jp_kun IS NOT NEW.jp_kun OR OLD.cn_pinyin IS NOT NEW.cn_pinyin
BEGIN
  DELETE FROM reading_index WHERE character_id = OLD.character_id AND track = OLD.track;
  INSERT OR IGNORE INTO reading_index (character_id, track, normalized)
  SELECT character_id, track, normalized FROM normalized_character_readings
  WHERE character_id = NEW.character_id AND track = NEW.track AND normalized <> '';
END;

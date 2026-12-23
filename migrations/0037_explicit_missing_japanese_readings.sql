-- 梨 has the genuine kun reading なし. A standalone hyphen normalizes to an empty index value.
UPDATE character_tracks SET jp_on = '-' WHERE track = 'jp' AND jp_on = 'なし';
UPDATE character_tracks SET jp_kun = '-' WHERE track = 'jp' AND jp_kun = 'なし' AND glyph <> '梨';

DELETE FROM reading_index WHERE track = 'jp';
INSERT OR IGNORE INTO reading_index (character_id, track, normalized)
SELECT character_id, track, normalized FROM normalized_character_readings
WHERE track = 'jp' AND normalized <> '';

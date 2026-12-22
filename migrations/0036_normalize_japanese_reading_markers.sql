DROP VIEW normalized_character_readings;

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
  WHEN 'jp' THEN replace(reading, '-', '')
  WHEN 'cn' THEN
    replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(reading, 'ā', 'a'), 'á', 'a'), 'ǎ', 'a'), 'à', 'a'), 'ē', 'e'), 'é', 'e'), 'ě', 'e'), 'è', 'e'), 'ī', 'i'), 'í', 'i'), 'ǐ', 'i'), 'ì', 'i'), 'ō', 'o'), 'ó', 'o'), 'ǒ', 'o'), 'ò', 'o'), 'ū', 'u'), 'ú', 'u'), 'ǔ', 'u'), 'ù', 'u'), 'ü', 'v'), 'ǖ', 'v'), 'ǘ', 'v'), 'ǚ', 'v'), 'ǜ', 'v')
END AS normalized
FROM readings
UNION ALL
SELECT character_id, track, trim(kr_reading)
FROM character_tracks WHERE track = 'kr' AND kr_reading IS NOT NULL;

DELETE FROM reading_index;

INSERT OR IGNORE INTO reading_index (character_id, track, normalized)
SELECT character_id, track, normalized FROM normalized_character_readings WHERE normalized <> '';

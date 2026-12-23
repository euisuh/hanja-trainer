import type { Track } from "../../shared/types";

const SEARCH_PAGE = 50;

// NFC folds CJK compatibility ideographs (U+F900 block) to their unified form.
// A glyph that is not a canonical key (e.g. 学 for 學) resolves through character_tracks.
export async function resolveCharacterKey(db: D1Database, input: string): Promise<string | null> {
  const key = input.normalize("NFC");
  const row = await db.prepare(`
    SELECT key FROM (
      SELECT key, 0 AS rank FROM characters WHERE key = ?1
      UNION ALL
      SELECT c.key, 1 AS rank FROM character_tracks ct JOIN characters c ON c.id = ct.character_id WHERE ct.glyph = ?1
    ) ORDER BY rank, key LIMIT 1
  `).bind(key).all<{ key: string }>();
  return row.results[0]?.key ?? null;
}

export async function searchReadings(db: D1Database, reading: string, after = "") {
  const katakana = reading.replace(/[ぁ-ゖ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60));
  const { results } = await db.prepare(`
    SELECT c.key, c.meaning_en AS meaningEn
    FROM characters c JOIN (
      SELECT DISTINCT character_id FROM reading_index WHERE normalized IN (?1, ?2)
    ) matches ON matches.character_id = c.id
    WHERE c.key > ?3
    ORDER BY c.key LIMIT ${SEARCH_PAGE + 1}
  `).bind(reading, katakana, after).all<{ key: string; meaningEn: string }>();
  const characters = results.slice(0, SEARCH_PAGE);
  return { characters, nextAfter: results.length > SEARCH_PAGE ? characters[SEARCH_PAGE - 1].key : null };
}

const levelColumn = { kr: "kr_level", jp: "jp_jlpt", cn: "cn_hsk" };

export async function charactersAtLevel(db: D1Database, track: Track, level: string, after: string) {
  const { results } = await db.prepare(`
    SELECT c.key, ct.glyph, c.meaning_en AS meaningEn
    FROM character_tracks ct JOIN characters c ON c.id = ct.character_id
    WHERE ct.track = ?1 AND ct.${levelColumn[track]} = ?2 AND c.key > ?3
    ORDER BY c.key LIMIT 101
  `).bind(track, level, after).all<{ key: string; glyph: string; meaningEn: string }>();
  const characters = results.slice(0, 100);
  return { characters, nextAfter: results.length > 100 ? characters[99].key : null };
}

export async function characterCompounds(db: D1Database, key: string) {
  const { results } = await db.prepare(`
    SELECT DISTINCT w.track, w.glyph, w.reading, w.level, w.source_url AS sourceUrl
    FROM characters c JOIN word_members wm ON wm.character_id = c.id
    JOIN words w ON w.id = wm.word_id
    WHERE c.key = ?1
    ORDER BY w.track, w.level_ord, w.glyph, w.reading LIMIT 100
  `).bind(key).all<{ track: string; glyph: string; reading: string; level: string; sourceUrl: string }>();
  return results;
}

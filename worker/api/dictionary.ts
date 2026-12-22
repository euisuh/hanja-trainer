import { toHiragana } from "../../shared/kana";

export async function searchReadings(db: D1Database, reading: string) {
  const hiragana = toHiragana(reading);
  const katakana = hiragana.replace(/[ぁ-ゖ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60));
  const { results } = await db.prepare(`
    SELECT DISTINCT c.key, c.meaning_en AS meaningEn
    FROM character_tracks ct JOIN characters c ON c.id = ct.character_id
    WHERE ct.kr_reading = ?1 OR ct.cn_pinyin = ?1
      OR instr('・' || ct.jp_on || '・', '・' || ?3 || '・') > 0
      OR instr('・' || ct.jp_kun || '・', '・' || ?2 || '・') > 0
    ORDER BY c.key LIMIT 50
  `).bind(reading, hiragana, katakana).all<{ key: string; meaningEn: string }>();
  return results;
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

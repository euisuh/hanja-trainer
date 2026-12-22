import { toHiragana } from "../../shared/kana";

import type { Track } from "../../shared/types";

const toneGroups = { a: "āáǎà", e: "ēéěè", i: "īíǐì", o: "ōóǒò", u: "ūúǔù", v: "üǖǘǚǜ" };
export function normalizeReading(reading: string) {
  const kana = toHiragana(reading.normalize("NFKC").trim()).replace(/^-+|-+$/gu, "");
  const pinyin = kana.toLowerCase().replace(/u:/gu, "ü");
  if (!/^[a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+[0-5]?$/u.test(pinyin)) return kana;
  return Object.entries(toneGroups).reduce(
    (folded, [plain, marked]) => folded.replace(new RegExp(`[${marked}]`, "gu"), plain),
    pinyin.replace(/[0-5]$/u, ""),
  );
}

export async function searchReadings(db: D1Database, reading: string) {
  const katakana = reading.replace(/[ぁ-ゖ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60));
  const { results } = await db.prepare(`
    SELECT c.key, c.meaning_en AS meaningEn
    FROM characters c JOIN (
      SELECT DISTINCT character_id FROM reading_index WHERE normalized IN (?1, ?2)
    ) matches ON matches.character_id = c.id
    ORDER BY c.key LIMIT 50
  `).bind(reading, katakana).all<{ key: string; meaningEn: string }>();
  return results;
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

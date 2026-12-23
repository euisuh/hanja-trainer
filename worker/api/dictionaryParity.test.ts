/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-runtime-typeof -- Test adapter for node:sqlite rows. */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterAll, expect, test } from "vitest";
import { exportCjk } from "../../scripts/export-cjk";
// @ts-expect-error The offline server is plain JavaScript.
import { offlineDictionary } from "../../scripts/dictionary-mcp.mjs";
import { emitSeedSql, emitWordSeedSql, parseSeed, parseWordSeed } from "../../scripts/seed";
import { applyMigrations } from "../test/schema";
import { normalizeReading } from "../../shared/dictionary-mcp.mjs";
import { charactersAtLevel, characterCompounds, resolveCharacterKey, searchReadings } from "./dictionary";

const files = (directory: string) => readdirSync(directory).filter((name) => name.endsWith(".json")).sort();
const sqlite = new DatabaseSync(":memory:");
applyMigrations(sqlite);
for (const name of files("data/characters")) sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync(`data/characters/${name}`, "utf8")))));
for (const name of files("data/words")) sqlite.exec(emitWordSeedSql(parseWordSeed(JSON.parse(readFileSync(`data/words/${name}`, "utf8")))));

const db = Object.create(null) as D1Database;
db.prepare = (sql: string) => {
  let values: SQLInputValue[] = [];
  const statement = Object.create(null) as D1PreparedStatement;
  statement.bind = (...bound: SQLInputValue[]) => { values = bound; return statement; };
  statement.all = async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[], success: true, meta: Object.create(null) as D1Result["meta"] });
  return statement;
};

const directory = mkdtempSync(join(tmpdir(), "hanja-parity-"));
const snapshot = join(directory, "cjk-v1.json");
writeFileSync(snapshot, JSON.stringify(exportCjk()));
const offline = offlineDictionary(new URL(`file://${snapshot}`));
afterAll(() => { rmSync(directory, { recursive: true, force: true }); sqlite.close(); });

async function tool(name: string, args: Record<string, string>): Promise<object> {
  const response = await offline({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  return JSON.parse(response.result.content[0].text).data;
}

test("offline search matches the SQL API for every indexed reading", async () => {
  const readings = (sqlite.prepare("SELECT DISTINCT normalized FROM reading_index ORDER BY normalized").all() as Array<{ normalized: string }>).map(({ normalized }) => normalized);
  expect(readings.length).toBeGreaterThan(100);
  // The router normalizes the query before searching, so the SQL side does too.
  for (const reading of new Set(readings.map(normalizeReading))) {
    let after = "";
    for (;;) {
      const expected = await searchReadings(db, reading, after);
      expect(await tool("lookup_reading", { reading, after }), `${reading} ${after}`).toEqual(expected);
      if (!expected.nextAfter) break;
      after = expected.nextAfter;
    }
  }
}, 120_000);

test("search pages past 50 results instead of truncating", async () => {
  const first = await searchReadings(db, "コウ");
  expect(first.characters).toHaveLength(50);
  expect(first.nextAfter).toBe(first.characters[49].key);
  const second = await searchReadings(db, "コウ", first.nextAfter!);
  expect(second.characters.length).toBeGreaterThan(0);
});

test("glyph, compatibility ideograph and unknown keys resolve the same offline and in SQL", async () => {
  const rows = sqlite.prepare("SELECT DISTINCT c.key, ct.glyph FROM characters c JOIN character_tracks ct ON ct.character_id = c.id WHERE ct.glyph <> c.key").all() as Array<{ key: string; glyph: string }>;
  expect(rows.length).toBeGreaterThan(100);
  for (const { glyph } of rows.slice(0, 50)) {
    const canonical = await resolveCharacterKey(db, glyph);
    expect(canonical, glyph).not.toBeNull();
    expect(await tool("compounds", { key: glyph }), glyph).toEqual({ compounds: await characterCompounds(db, canonical!) });
  }
  expect(await resolveCharacterKey(db, "學")).toBe("學");
  // U+F902 is a compatibility ideograph whose NFC form is 車.
  expect(await resolveCharacterKey(db, "\uF902")).toBe("車");
  expect(await tool("compounds", { key: "\uF902" })).toEqual({ compounds: await characterCompounds(db, "車") });
  expect(await resolveCharacterKey(db, "𠀀")).toBeNull();
  const response = await offline({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "compounds", arguments: { key: "𠀀" } } });
  expect(response.result.isError).toBe(true);
});

test("offline level paging and compounds match the SQL API", async () => {
  const levels = sqlite.prepare("SELECT DISTINCT track, COALESCE(kr_level, jp_jlpt, cn_hsk) AS level FROM character_tracks").all() as Array<{ track: "kr" | "jp" | "cn"; level: string }>;
  for (const { track, level } of levels) {
    let after = "";
    for (;;) {
      const expected = await charactersAtLevel(db, track, level, after);
      expect(await tool("level_list", { track, level, after }), `${track} ${level} ${after}`).toEqual(expected);
      if (!expected.nextAfter) break;
      after = expected.nextAfter;
    }
  }
  const keys = (sqlite.prepare("SELECT DISTINCT c.key FROM characters c JOIN word_members wm ON wm.character_id = c.id").all() as Array<{ key: string }>).map(({ key }) => key);
  expect(keys.length).toBeGreaterThan(100);
  for (const key of keys) expect(await tool("compounds", { key }), key).toEqual({ compounds: await characterCompounds(db, key) });
});

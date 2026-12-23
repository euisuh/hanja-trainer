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
import { charactersAtLevel, characterCompounds, searchReadings } from "./dictionary";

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
    expect(await tool("lookup_reading", { reading }), reading).toEqual({ characters: await searchReadings(db, reading) });
  }
}, 120_000);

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

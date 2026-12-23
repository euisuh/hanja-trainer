/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/require-safety-comment-for-type-assertion -- Existing SQLite D1 test adapter predates changed-file lint; conversation assertions use same adapter. */
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CharacterDetailResponse, CreateSessionRequest, DueReviewsResponse, ProfileResponse, StartSessionResponse, SubmitConversationAttemptRequest, SubmitReviewRequest, SubmitReviewResponse } from "../../shared/api";
import { emitSeedSql, parseSeed } from "../../scripts/seed";
import { createSessionToken, randomSecret } from "../auth/pin";
import { ScheduleConflict } from "../db/scheduleConflict";
import { applyMigrations } from "../test/schema";
import { MAX_PROFILE_XP } from "../../shared/session";
import { importLearningData, exportLearningData, MAX_IMPORT_BYTES } from "./export";
import { getStats } from "./stats";
import { createSession } from "./sessions";
import { parseReviewRequest, submitReview, submitReviewBatch } from "./reviews";
import { parseConversationAttempt, submitConversationAttemptBatch } from "./conversationAttempts";
import { routeApiRequest } from "./router";
import worker from "../index";

function d1Result<T>(results: T[], changes = 0): D1Result<T> {
  return { results, success: true, meta: { duration: 0, size_after: 0, rows_read: 0, rows_written: changes, last_row_id: 0, changed_db: changes > 0, changes } };
}

type QueryBudget = { bindingCalls: number; statements: number };
type TestStatement = D1PreparedStatement & { execute: <T>() => D1Result<T> };

function d1(sqlite: DatabaseSync, budget: QueryBudget): D1Database {
  const adapter = Object.create(null) as D1Database;
  let batching = false;
  adapter.prepare = (query: string) => {
    let values: SQLInputValue[] = [];
    const prepared = Object.create(null) as TestStatement;
    prepared.bind = (...bound: unknown[]) => {
      values = bound.map((value) => {
        if (typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value === null) return value;
        throw new Error(`Unsupported test binding: ${String(value)}`);
      });
      return prepared;
    };
    prepared.execute = <T>() => {
      if (/^\s*SELECT\b/i.test(query)) return d1Result(sqlite.prepare(query).all(...values) as T[]);
      const result = sqlite.prepare(query).run(...values);
      return d1Result<T>([], Number(result.changes));
    };
    prepared.first = async <T>() => {
      if (!batching) { budget.bindingCalls += 1; budget.statements += 1; }
      return prepared.execute<T>().results[0] ?? null;
    };
    prepared.all = async <T>() => {
      if (!batching) { budget.bindingCalls += 1; budget.statements += 1; }
      return prepared.execute<T>();
    };
    prepared.run = async <T>() => {
      if (!batching) { budget.bindingCalls += 1; budget.statements += 1; }
      return prepared.execute<T>();
    };
    return prepared;
  };
  adapter.batch = async <T>(statements: D1PreparedStatement[]) => {
    budget.bindingCalls += 1;
    budget.statements += statements.length;
    batching = true;
    sqlite.exec("BEGIN");
    try {
      const results = statements.map((statement) => (statement as TestStatement).execute<T>());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    } finally { batching = false; }
  };
  return adapter;
}

function setup() {
  const sqlite = new DatabaseSync(":memory:");
  const budget = { bindingCalls: 0, statements: 0 };
  applyMigrations(sqlite);
  sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync("data/characters/kr-8geup.json", "utf8")) as unknown)));
  sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync("data/characters/jp-jlpt-n5.json", "utf8")) as unknown)));
  sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync("data/characters/cn-hsk1.json", "utf8")) as unknown)));
  return { sqlite, budget, env: dictionaryTestEnv(sqlite, budget) };
}

function dictionaryTestEnv(sqlite: DatabaseSync, budget: QueryBudget): Env {
  return {
    DB: d1(sqlite, budget),
    DICTIONARY_LIMIT: { limit: async () => ({ success: true }) },
    get AUDIO(): R2Bucket { throw new Error("Unexpected audio access"); },
    get ASSETS(): Fetcher { throw new Error("Unexpected asset access"); },
  };
}

function post(path: string, body: unknown, env: Env) {
  return routeApiRequest(new Request(`https://test${path}`, { method: "POST", headers: { "content-type": "application/json", "x-hanja-profile-id": "1" }, body: JSON.stringify(body) }), env);
}

function conversationChunk(sqlite: DatabaseSync, role: "say" | "hear" = "say") {
  const unitId = Number(sqlite.prepare("INSERT INTO conv_units (ord, title_ko, goal_ko) VALUES (1, '반복', '다시 묻기')").run().lastInsertRowid);
  const chunkId = Number(sqlite.prepare(`
    INSERT INTO conv_chunks (unit_id, ord, ja, kana, ko_cue, register, role, source_kind, source_ref, audio_key)
    VALUES (?, 1, 'もう一度お願いします', 'もういちどおねがいします', '다시 말해 주세요', 'polite', ?, 'corpus', 'Tatoeba #1', 'jp/c/test.mp3')
  `).run(unitId, role).lastInsertRowid);
  return { chunkId, unitId };
}

describe("review and session API", () => {
  const databases: DatabaseSync[] = [];
  afterEach(() => { for (const database of databases.splice(0)) database.close(); });

  it("schedules once per session card and exposes the state immediately", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const input: SubmitReviewRequest = { sessionId: "session-a", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 4_000, mode: "lesson" };
    const first = await post("/api/reviews", input, fixture.env);
    expect(first.status).toBe(200);
    const response = await first.json() as SubmitReviewResponse;
    const stateBeforeRetry = fixture.sqlite.prepare("SELECT * FROM review_states").get();
    const retry = await post("/api/reviews", input, fixture.env);
    expect(await retry.json()).toEqual(response);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log").get()).toEqual({ count: 1 });
    expect(fixture.sqlite.prepare("SELECT * FROM review_states").get()).toEqual(stateBeforeRetry);

    const detail = await routeApiRequest(new Request("https://test/api/characters/%E9%87%91"), fixture.env);
    const payload = await detail.json() as CharacterDetailResponse;
    expect(payload.tracks.find((track) => track.track === "kr")?.review_state).toMatchObject({ total_count: 1, correct_count: 1 });
  });

  it("advances both distinct concurrent reviews for the same character", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const input: SubmitReviewRequest = { sessionId: "first", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 1000, mode: "review" };
    const now = new Date("2026-09-08T00:00:00Z");
    await Promise.all([
      submitReview(fixture.env.DB, 1, input, now),
      submitReview(fixture.env.DB, 1, { ...input, sessionId: "second" }, now),
    ]);
    expect(fixture.sqlite.prepare("SELECT reps, total_count FROM review_states").get()).toEqual({ reps: 2, total_count: 2 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log").get()).toEqual({ count: 2 });
  });

  it("returns retryable 503 when review schedules keep conflicting", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    // SAFETY: All non-batch methods use the existing SQLite D1 test adapter.
    const racingDb = Object.create(fixture.env.DB) as D1Database;
    racingDb.batch = async () => { throw new Error("NOT NULL constraint failed: review_states.reps"); };
    fixture.env.DB = racingDb;
    const response = await post("/api/reviews/batch", [{
      sessionId: "conflict", cardIndex: 0, characterKey: "金", track: "kr",
      correct: true, skipped: false, elapsedMs: 1000, mode: "review",
    }], fixture.env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "schedule_conflict" } });
  });

  it("rejects excessive XP imports and bounds legacy and keyed session credits", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    const backup = await (await exportLearningData(env.DB, 1)).json<{ profile: { xp: number } }>();
    backup.profile.xp = Number.MAX_SAFE_INTEGER;
    await expect(importLearningData(env.DB, 1, backup)).rejects.toThrow();
    expect(sqlite.prepare("SELECT xp FROM profile WHERE id = 1").get()).toEqual({ xp: 0 });
    backup.profile.xp = MAX_PROFILE_XP - 5;
    expect((await importLearningData(env.DB, 1, backup)).status).toBe(200);
    const now = new Date();
    const session = { mode: "lesson", startedAt: now.toISOString(), endedAt: now.toISOString(), answered: 1, correct: 1, skipped: 0, bestCombo: 1, xp: 10 } as const;
    expect((await createSession(env.DB, 1, { ...session, sessionId: "xp-cap" }, now)).xp).toBe(MAX_PROFILE_XP);
    expect((await createSession(env.DB, 1, { ...session, sessionId: "xp-cap" }, now)).todayXp).toBe(10);
    expect((await createSession(env.DB, 1, session, now)).xp).toBe(MAX_PROFILE_XP);
  });

  it("exposes multilingual dictionary entries without a profile session", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    fixture.sqlite.prepare("UPDATE profile SET pin_hash = 'locked' WHERE id = 1").run();
    const request = new Request("https://test/api/v1/characters/%E4%B8%80", { headers: { origin: "https://dictionary.example" } });
    const response = await routeApiRequest(request, fixture.env);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const body = await response.json();
    expect(body).toMatchObject({ key: "一", tracks: expect.arrayContaining([{ track: "kr" }, { track: "jp" }, { track: "cn" }].map((track) => expect.objectContaining(track))) });
    expect(body).not.toHaveProperty("review_state");
    expect((await routeApiRequest(new Request("https://test/api/characters/%E4%B8%80"), fixture.env)).status).toBe(401);
  });

  it("backfills normalized readings for deployed curriculum rows", async () => {
    const sqlite = new DatabaseSync(":memory:"); databases.push(sqlite);
    for (const name of ["0001_init", "0008_unit_test_out", "0013_sentence_readings", "0015_curriculum_unit_level_ord"]) {
      sqlite.exec(readFileSync(`migrations/${name}.sql`, "utf8"));
    }
    sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync("data/characters/kr-4geup.json", "utf8")) as unknown)));
    sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync("data/characters/jp-jlpt-n5.json", "utf8")) as unknown)));
    sqlite.exec(readFileSync("migrations/0035_reading_index.sql", "utf8"));
    expect(sqlite.prepare("SELECT normalized FROM reading_index WHERE normalized = 'ひと-つ'").get()).toBeDefined();
    sqlite.exec(readFileSync("migrations/0036_normalize_japanese_reading_markers.sql", "utf8"));
    expect(sqlite.prepare("SELECT normalized FROM reading_index WHERE normalized = 'ひと-つ'").get()).toBeUndefined();
    const japanese = sqlite.prepare(`
      SELECT c.key FROM reading_index ri JOIN characters c ON ri.character_id = c.id
      WHERE ri.track = 'jp' AND ri.normalized = 'ひとつ'
    `).all();
    expect(japanese).toContainEqual({ key: "一" });
    const env = dictionaryTestEnv(sqlite, { bindingCalls: 0, statements: 0 });
    const response = await routeApiRequest(new Request("https://test/api/v1/search?reading=적"), env);
    expect(await response.json()).toMatchObject({ characters: expect.arrayContaining([expect.objectContaining({ key: "籍" })]) });
  });

  it("does not cache dictionary error responses", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    for (const [path, status] of [["/api/v1/characters/%E9%BE%98%E9%BE%98", 404], ["/api/v1/characters/%E0%A4%A", 400], ["/api/v1/characters?track=jp", 400]] as const) {
      const response = await routeApiRequest(new Request(`https://test${path}`), env);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    }
  });

  it("removes the old missing-reading marker from search while preserving 梨", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync("data/characters/jp-jlpt-n1.json", "utf8")) as unknown)));
    sqlite.exec(`UPDATE character_tracks SET jp_kun = 'なし' WHERE track = 'jp' AND glyph = '一';`);
    sqlite.exec(readFileSync("migrations/0037_explicit_missing_japanese_readings.sql", "utf8"));
    const response = await routeApiRequest(new Request("https://test/api/v1/search?reading=なし"), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ characters: [{ key: "梨" }] });
    expect(sqlite.prepare("SELECT jp_kun FROM character_tracks WHERE track = 'jp' AND glyph = '一'").get()).toEqual({ jp_kun: "-" });
  });

  it("searches kana readings and lists attributed compounds without a profile", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    sqlite.exec(`
      UPDATE profile SET pin_hash = 'locked' WHERE id = 1;
      UPDATE character_tracks SET jp_on = 'べつ・ガク' WHERE track = 'jp'
        AND character_id = (SELECT id FROM characters WHERE key = '一');
      INSERT INTO words (track, glyph, reading, level, level_ord, source_url)
        VALUES ('jp', '一一', 'いちいち', 'N5', 1, 'https://example.test/source');
      INSERT INTO word_members (word_id, character_id, position)
        SELECT last_insert_rowid(), id, 0 FROM characters WHERE key = '一';
    `);
    const get = (path: string) => routeApiRequest(new Request(`https://test/api/v1/${path}`), env);
    const prepare = vi.spyOn(env.DB, "prepare");
    const matches = await get("search?reading=がく");
    expect(matches.headers.get("access-control-allow-origin")).toBe("*");
    expect(await matches.json()).toMatchObject({ characters: [{ key: "一", meaningEn: "one" }, { key: "學", meaningEn: "learning, knowledge" }] });
    const query = prepare.mock.calls[0][0];
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all("がく", "ガク");
    expect(plan.some(({ detail }) => String(detail).includes("idx_reading_index_normalized"))).toBe(true);
    expect(await (await get("search?reading=が")).json()).toEqual({ characters: [], nextAfter: null });
    expect((await get("search")).status).toBe(400);
    expect(await (await get("search?reading=gaku")).json()).toEqual({ characters: [], nextAfter: null });
    expect(await (await get("characters/一/compounds")).json()).toMatchObject({
      compounds: [{ track: "jp", glyph: "一一", sourceUrl: "https://example.test/source" }],
    });
  });

  it.each([
    ["교", "敎"],
    ["자", "籍"],
    ["ba", "八"],
    ["ba4", "八"],
    ["bā", "八"],
    ["ビ", "日"],
    ["ひとつ", "一"],
    ["ひと-つ", "一"],
    ["まなぶ", "學"],
    ["ガク", "學"],
    ["がく", "學"],
  ])("normalizes public reading %s", async (reading, key) => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    sqlite.exec(emitSeedSql(parseSeed(JSON.parse(readFileSync("data/characters/kr-4geup.json", "utf8")) as unknown)));
    sqlite.exec(`
      UPDATE character_tracks SET kr_reading = '가르칠 교' WHERE track = 'kr'
        AND character_id = (SELECT id FROM characters WHERE key = '敎');
      UPDATE character_tracks SET jp_kun = 'ひ・-び・-か' WHERE track = 'jp'
        AND character_id = (SELECT id FROM characters WHERE key = '日');
    `);
    const response = await routeApiRequest(new Request(`https://test/api/v1/search?reading=${encodeURIComponent(reading)}`), env);
    expect(await response.json()).toMatchObject({ characters: expect.arrayContaining([expect.objectContaining({ key })]) });
  });

  it("reuses edge cache entries for equivalent readings", async () => {
    const { sqlite, env, budget } = setup(); databases.push(sqlite);
    const entries = new Map<string, Response>();
    const edge = {
      match: async (key: Request) => entries.get(key.url)?.clone(),
      put: async (key: Request, response: Response) => { entries.set(key.url, response); },
    };
    vi.stubGlobal("caches", { default: edge });
    try {
      const get = (reading: string) => routeApiRequest(new Request(`https://test/api/v1/search?reading=${reading}`), env);
      const first = await (await get("ba1")).json();
      const calls = budget.bindingCalls;
      expect(await (await get("bā")).json()).toEqual(first);
      expect(budget.bindingCalls).toBe(calls);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("serves a cached reading after the caller exhausts its quota", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    const entries = new Map<string, Response>();
    vi.stubGlobal("caches", { default: {
      match: async (key: Request) => entries.get(key.url)?.clone(),
      put: async (key: Request, response: Response) => { entries.set(key.url, response); },
    } });
    const limit = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValue({ success: false });
    env.DICTIONARY_LIMIT.limit = limit;
    const search = (reading: string) => routeApiRequest(new Request(`https://test/api/v1/search?reading=${reading}`), env);
    try {
      expect((await search("ba")).status).toBe(200);
      expect((await search("other")).status).toBe(429);
      expect((await search("bā")).status).toBe(200);
      expect(limit.mock.calls).toEqual([
        [{ key: "https://test/api/v1/search?reading=ba" }],
        [{ key: "https://test/api/v1/search?reading=other" }],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("serves MCP tools without profile access and validates HTTP transport", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    const url = "https://test/mcp";
    const send = (body: { id?: number; method: string; params?: { protocolVersion: string } | { name: string; arguments: { reading: string } } }, headers?: HeadersInit) => routeApiRequest(new Request(url, {
      method: "POST", body: JSON.stringify({ jsonrpc: "2.0", ...body }), headers,
    }), env);
    const initialized = await send({ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
    expect(await initialized.json()).toMatchObject({ id: 1, result: { protocolVersion: "2025-11-25" } });
    expect((await send({ method: "notifications/initialized" })).status).toBe(202);
    expect((await routeApiRequest(new Request(url), env)).status).toBe(405);
    expect((await send({ id: 2, method: "ping" }, { origin: "https://other.test" })).status).toBe(403);
    expect((await send({ id: 2, method: "ping" }, { "mcp-protocol-version": "invalid" })).status).toBe(400);
    const result = await send({
      id: 3, method: "tools/call", params: { name: "lookup_reading", arguments: { reading: "ひとつ" } },
    });
    const body = await result.json<{ result: { content: { text: string }[] } }>();
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({ data: { characters: [{ key: "一" }] } });
    env.DICTIONARY_LIMIT.limit = async () => ({ success: false });
    expect((await send({ id: 4, method: "tools/list" })).status).toBe(429);
  });

  it("limits distinct searches before they can query D1", async () => {
    const { sqlite, env, budget } = setup(); databases.push(sqlite);
    const counts = new Map<string, number>();
    env.DICTIONARY_LIMIT.limit = async ({ key }) => {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { success: count <= 2 };
    };
    const get = (reading: string, ip = "192.0.2.10") => worker.fetch(new Request(
      `https://test/api/v1/search?reading=${reading}`, { headers: { "cf-connecting-ip": ip } },
    ) as Parameters<typeof worker.fetch>[0], env);
    expect((await get("one")).status).toBe(200);
    expect((await get("two")).status).toBe(200);
    const calls = budget.bindingCalls;
    const blocked = await get("three");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    expect(budget.bindingCalls).toBe(calls);
    expect((await get("three", "192.0.2.11")).status).toBe(200);
  });

  it("lists public characters by track and level with an exclusive cursor", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    const get = (query: string) => routeApiRequest(new Request(`https://test/api/v1/characters?${query}`), env);
    const response = await get("track=jp&level=N5");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toMatchObject({
      characters: expect.arrayContaining([expect.objectContaining({ key: "一", glyph: "一" })]),
    });
    const after = await (await get("track=jp&level=N5&after=一")).json<{ characters: { key: string }[] }>();
    expect(after.characters.every(({ key }) => key > "一")).toBe(true);
    expect(await (await get("track=jp&level=missing")).json()).toEqual({ characters: [], nextAfter: null });
    expect((await get("track=no&level=N5")).status).toBe(400);
    expect((await get(`track=jp&level=${"N".repeat(25)}`)).status).toBe(400);
    expect((await get(`track=jp&level=N5&after=${"日".repeat(17)}`)).status).toBe(400);
  });

  it("round-trips a backup above the former 12 MiB limit and exports beyond the current limit", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    const insert = sqlite.prepare(`
      INSERT INTO review_log (profile_id, character_id, track, rating, answered_at, correct,
        elapsed_ms, scheduled_days_before, scheduled_days_after, mode, session_id, card_index)
      SELECT 1, c.id, 'kr', 3, 1800000000000, 1, 1000, 0, 1, 'review', ?, ?
      FROM characters c WHERE c.key = '金'
    `);
    const session = "학습".repeat(75);
    sqlite.exec("BEGIN");
    for (let index = 0; index < 20_000; index++) insert.run(session + Math.floor(index / 1000), index % 1000);
    sqlite.exec("COMMIT");
    const get = () => routeApiRequest(new Request("https://test/api/export"), env);
    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(Buffer.byteLength(body)).toBeGreaterThan(12 * 1024 * 1024);
    expect(response.headers.get("x-hanja-backup-warning")).toBeNull();
    sqlite.exec("DELETE FROM review_log");
    const restored = await routeApiRequest(new Request("https://test/api/import", {
      method: "POST", headers: { "x-hanja-profile-id": "1" }, body,
    }), env);
    expect(restored.status).toBe(200);
    expect(await (await get()).text()).toBe(body);

    sqlite.exec(`INSERT INTO review_log (profile_id, character_id, track, rating, answered_at, correct,
      elapsed_ms, scheduled_days_before, scheduled_days_after, mode, session_id, card_index)
      SELECT profile_id, character_id, track, rating, answered_at, correct,
        elapsed_ms, scheduled_days_before, scheduled_days_after, mode, 'extra-' || session_id, card_index
      FROM review_log`);
    const oversized = await get();
    expect(oversized.status).toBe(200);
    expect(oversized.headers.get("content-disposition")).toContain("attachment");
    expect(oversized.headers.get("x-hanja-backup-warning")).toBe("restore-limit-exceeded");
    expect(Buffer.byteLength(await oversized.text())).toBeGreaterThan(MAX_IMPORT_BYTES);
  });

  it("reads all backup sections within one database batch", async () => {
    const { sqlite, budget, env } = setup(); databases.push(sqlite);
    await submitReview(env.DB, 1, {
      sessionId: "snapshot", cardIndex: 0, characterKey: "金", track: "kr",
      correct: true, skipped: false, elapsedMs: 1000, mode: "review",
    }, new Date());
    const calls = budget.bindingCalls;
    const backup = await exportLearningData(env.DB, 1);
    expect(await backup.json()).toMatchObject({
      cards: [{ character_key: "金", reps: 1 }],
      reviews: [{ session_id: "snapshot" }],
    });
    expect(budget.bindingCalls - calls).toBe(1);
  });

  it("exports only the selected profile's learning data and excludes credentials", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = new Date("2026-09-08T00:00:00Z");
    const guestId = Number(fixture.sqlite.prepare("INSERT INTO profile (name, is_demo) VALUES ('private-guest', 1)").run().lastInsertRowid);
    const review: SubmitReviewRequest = { sessionId: "owner-review", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 1000, mode: "review" };
    await submitReview(fixture.env.DB, 1, review, now);
    await submitReview(fixture.env.DB, guestId, { ...review, sessionId: "private-guest-review" }, now);
    await createSession(fixture.env.DB, 1, {
      mode: "review", startedAt: now.toISOString(), endedAt: now.toISOString(),
      answered: 1, correct: 1, skipped: 0, bestCombo: 1, xp: 10,
    }, now);
    const response = await routeApiRequest(new Request("https://test/api/export"), fixture.env);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.text();
    expect(body).not.toContain("private-guest");
    expect(body).not.toMatch(/pin_|recovery_|secret/u);
    expect(JSON.parse(body)).toMatchObject({
      schemaVersion: 2, profile: { xp: 10 }, cards: [{ character_key: "金", reps: 1 }],
      reviews: [{ session_id: "owner-review" }], sessions: [{ mode: "review" }],
    });
    fixture.sqlite.prepare("UPDATE profile SET pin_hash = 'locked' WHERE id = 1").run();
    expect((await routeApiRequest(new Request("https://test/api/export"), fixture.env)).status).toBe(401);
  });

  it("restores portable Talk and study records into another profile without duplicating history", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const { sqlite, env } = fixture;
    const now = new Date();
    const { chunkId, unitId } = conversationChunk(sqlite);
    const sceneId = Number(sqlite.prepare(`INSERT INTO conv_scenes (unit_id, ord, title_ko, setting_ko, goal_ko)
      VALUES (?, 1, '장면', '상황', '목표')`).run(unitId).lastInsertRowid);
    sqlite.prepare("INSERT INTO conv_unit_chunks (unit_id, chunk_id, ord) VALUES (?, ?, 1)").run(unitId, chunkId);
    sqlite.prepare("UPDATE conv_chunks SET key = 'repeat-please' WHERE id = ?").run(chunkId);
    sqlite.prepare("INSERT INTO conv_templates (key, unit_id, ord, ja_template, kana_template, cue_ko, register, slots) VALUES ('repeat', ?, 1, '___を', '___を', '말하기', 'polite', '[]')").run(unitId);
    sqlite.exec(`
      UPDATE profile SET appearance = 'notebook', sound_mode = 'off' WHERE id = 1;
      INSERT INTO conv_template_states (profile_id, template_id, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, due)
        SELECT 1, id, 1, 5, 0, 1, 2, 0, 2, 1800000000000 FROM conv_templates;
      INSERT INTO conv_checkins (profile_id, unit_id, at, note) SELECT 1, id, 1800000000000, '연습' FROM conv_units;
      INSERT INTO curriculum_unit_completion_members (profile_id, unit_id, character_id, completed_at)
        SELECT 1, unit_id, character_id, 1800000000000 FROM curriculum_unit_members LIMIT 1;
      INSERT INTO placement_results (profile_id, track, level_ord, level_badge, accuracy, detail, taken_at)
        WITH RECURSIVE positions(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM positions WHERE n < 251)
        SELECT 1, 'kr', 1, '8급', 50, 'placement', 1800000000000 + n FROM positions;
      INSERT INTO placement_results (profile_id, track, level_ord, level_badge, accuracy, detail, taken_at)
        SELECT profile_id, track, level_ord, level_badge, accuracy, detail, taken_at FROM placement_results WHERE id = 1;
    `);
    await submitConversationAttemptBatch(env.DB, 1, [{ clientAttemptId: "talk-portable", chunkId, sceneId, role: "say", grade: "good", answeredAt: now.getTime() }], now);
    await submitReview(env.DB, 1, { sessionId: "portable", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 1000, mode: "review" }, now);
    await createSession(env.DB, 1, { sessionId: "portable", mode: "review", startedAt: now.toISOString(), endedAt: now.toISOString(), answered: 1, correct: 1, skipped: 0, bestCombo: 1, xp: 10 }, now);
    const secret = randomSecret();
    const target = Number(sqlite.prepare("INSERT INTO profile (name, pin_secret) VALUES ('Target', ?)").run(secret).lastInsertRowid);
    const auth = async (id: number) => {
      const token = await createSessionToken(id, secret, now.getTime());
      return { authorization: `Bearer ${token}`, "x-hanja-profile-id": String(id) };
    };
    const targetHeaders = await auth(target);
    const exportProfile = async (headers: HeadersInit) => {
      const response = await routeApiRequest(new Request("https://test/api/export", { headers }), env, now.getTime());
      expect(response.status).toBe(200);
      return response.json<{ placements: unknown[]; cards: Array<{ due: number; stability: number; difficulty: number }>; reviews: Array<{ card_index: number }>; talkAttempts: Array<{ client_attempt_id: string; unit_ord: number | null; scene_ord: number | null }> }>();
    };
    sqlite.prepare("UPDATE profile SET pin_secret = ?, pin_hash = 'test' WHERE id = 1").run(secret);
    const backup = await exportProfile(await auth(1));
    expect(backup).toMatchObject({
      profile: { xp: 10, appearance: "notebook", sound_mode: "off" },
      talkAttempts: [{ client_attempt_id: "talk-portable", chunk_key: "repeat-please", scene_ord: 1, unit_ord: 1 }],
      talkChunks: [{ chunk_key: "repeat-please", reps: 1 }],
      talkTemplates: [{ template_key: "repeat", reps: 2 }],
      talkCheckins: [{ unit_ord: 1, note: "연습" }],
      curriculumCompletions: [expect.objectContaining({ completed_at: 1800000000000 })],
    });
    expect(backup.placements).toHaveLength(252);
    const restore = (body: unknown) => routeApiRequest(new Request("https://test/api/import", {
      method: "POST", headers: targetHeaders, body: JSON.stringify(body),
    }), env, now.getTime());
    expect((await restore({ ...backup, cards: [{ ...backup.cards[0], stability: 0, difficulty: 5 }] })).status).toBe(400);
    expect((await restore({ ...backup, cards: [{ ...backup.cards[0], due: Number.MAX_SAFE_INTEGER }] })).status).toBe(400);
    expect((await exportProfile(targetHeaders)).cards).toEqual([]);
    expect((await restore({ ...backup, talkAttempts: [{ ...backup.talkAttempts[0], unit_ord: 1, scene_ord: 999 }] })).status).toBe(400);
    expect((await restore({ ...backup, sessions: [{ mode: "review", client_session_id: "invalid",
      started_at: now.getTime(), ended_at: now.getTime(), answered: 1, correct: 1, skipped: 1, best_combo: 1, xp: 0 }] })).status).toBe(400);
    expect((await exportProfile(targetHeaders)).cards).toEqual([]);
    expect((await restore({ ...backup, schemaVersion: 1 })).status).toBe(200);
    expect((await exportProfile(targetHeaders)).talkAttempts).toEqual([]);
    expect((await restore(backup)).status).toBe(200);
    expect((await restore(backup)).status).toBe(200);
    expect(await exportProfile(targetHeaders)).toEqual(backup);
    const replay = await submitReview(env.DB, target, {
      sessionId: "portable", cardIndex: 0, characterKey: "金", track: "kr",
      correct: true, skipped: false, elapsedMs: 1000, mode: "review",
    }, now);
    expect(Number.isFinite(Date.parse(replay.due))).toBe(true);
    expect(await exportProfile(targetHeaders)).toEqual(backup);
    sqlite.prepare("UPDATE review_states SET reps = 9 WHERE profile_id = ?").run(target);
    expect((await restore(backup)).status).toBe(200);
    expect((await exportProfile(targetHeaders)).cards).toMatchObject([{ reps: 9 }]);
    const manyReviews = Array.from({ length: 1200 }, (_, index) => ({
      ...backup.reviews[0], card_index: index,
    }));
    const largeBackup = { ...backup, reviews: manyReviews };
    expect((await restore(largeBackup)).status).toBe(200);
    expect((await restore(largeBackup)).status).toBe(200);
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM review_log WHERE profile_id = ?").get(target))
      .toEqual({ count: 1200 });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM review_submissions WHERE profile_id = ?").get(target))
      .toEqual({ count: 1200 });
  });

  it("uses one public character cache key across query strings", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    const saved = new Map<string, Response>();
    const edge = {
      match: (request: Request) => Promise.resolve(saved.get(request.url)?.clone()),
      put: (request: Request, response: Response) => Promise.resolve().then(() => { saved.set(request.url, response); }),
    };
    vi.stubGlobal("caches", { default: edge });
    try {
      const path = "https://test/api/v1/characters/%E9%87%91";
      const ctx = { waitUntil: vi.fn() };
      const first = await routeApiRequest(new Request(path + "?one"), env, Date.now(), ctx);
      expect(first.status).toBe(200);
      expect(ctx.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
      await ctx.waitUntil.mock.calls[0][0];
      expect([...saved.keys()]).toEqual([path]);
      const second = await routeApiRequest(new Request(path + "?two"), env);
      expect([...saved.keys()]).toEqual([path]);
      expect(await second.text()).toBe(await first.text());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("recovers when a previously stored FSRS memory state is invalid", async () => {
    const { sqlite, env } = setup(); databases.push(sqlite);
    const now = new Date();
    const review: SubmitReviewRequest = {
      sessionId: "recover", cardIndex: 0, characterKey: "金", track: "kr",
      correct: true, skipped: false, elapsedMs: 1000, mode: "review",
    };
    await submitReview(env.DB, 1, review, now);
    sqlite.exec("UPDATE review_states SET state = 2, stability = 5, difficulty = 0");
    const recovered = await submitReview(env.DB, 1, { ...review, cardIndex: 1 }, now);
    expect(recovered.difficulty).toBeGreaterThanOrEqual(1);
    expect(recovered.stability).toBeGreaterThan(0);
  });

  it("persists identical Good schedules regardless of answer speed across batch replay", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = new Date("2026-09-08T00:00:00.000Z");
    const inputs: SubmitReviewRequest[] = [
      { sessionId: "speed", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 0, mode: "review" },
      { sessionId: "speed", cardIndex: 1, characterKey: "大", track: "kr", correct: true, skipped: false, elapsedMs: 3_600_000, mode: "review" },
    ];

    const responses = await submitReviewBatch(fixture.env.DB, 1, inputs, now);
    expect(responses[1]).toEqual(responses[0]);
    expect(fixture.sqlite.prepare("SELECT rating, elapsed_ms FROM review_log WHERE session_id = 'speed' ORDER BY card_index").all()).toEqual([
      { rating: 3, elapsed_ms: 0 },
      { rating: 3, elapsed_ms: 3_600_000 },
    ]);

    expect(await submitReviewBatch(fixture.env.DB, 1, inputs, now)).toEqual(responses);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log WHERE session_id = 'speed'").get()).toEqual({ count: 2 });
  });

  it("keeps delayed batch answers on their Asia/Seoul calendar days", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const receivedAt = new Date("2026-09-08T01:00:00.000Z");
    const inputs: SubmitReviewRequest[] = [
      { sessionId: "midnight", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 1_000, mode: "lesson", answeredAt: "2026-09-07T14:59:00.000Z" },
      { sessionId: "midnight", cardIndex: 1, characterKey: "大", track: "kr", correct: true, skipped: false, elapsedMs: 1_000, mode: "lesson", answeredAt: "2026-09-07T15:01:00.000Z" },
    ];

    await submitReviewBatch(fixture.env.DB, 1, inputs, receivedAt);

    expect(fixture.sqlite.prepare("SELECT answered_at FROM review_log ORDER BY card_index").all()).toEqual(inputs.map(({ answeredAt }) => ({ answered_at: Date.parse(answeredAt!) })));
    const stats = await getStats(fixture.env.DB, 1, receivedAt);
    expect(stats.calendar.filter(({ date }) => date === "2026-09-07" || date === "2026-09-08")).toEqual([
      { date: "2026-09-07", count: 1 },
      { date: "2026-09-08", count: 1 },
    ]);
  });

  it("schedules from event time without moving state backward on late replay", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const receivedAt = new Date("2026-09-08T12:00:00.000Z");
    const base = { characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 1_000, mode: "review" } as const;
    const delayed: SubmitReviewRequest = { ...base, sessionId: "timing", cardIndex: 0, answeredAt: "2026-08-01T00:00:00.000Z" };
    const delayedResponse = await submitReview(fixture.env.DB, 1, delayed, receivedAt);
    expect(Date.parse(delayedResponse.due)).toBeLessThan(receivedAt.getTime());
    expect(fixture.sqlite.prepare("SELECT last_review FROM review_states").get()).toEqual({ last_review: Date.parse(delayed.answeredAt!) });

    const newer: SubmitReviewRequest = { ...base, sessionId: "timing", cardIndex: 1, answeredAt: "2026-09-07T00:00:00.000Z" };
    await submitReview(fixture.env.DB, 1, newer, receivedAt);
    const older: SubmitReviewRequest = { ...base, sessionId: "timing", cardIndex: 2, answeredAt: "2026-08-15T00:00:00.000Z" };
    const olderResponse = await submitReview(fixture.env.DB, 1, older, receivedAt);
    const state = fixture.sqlite.prepare("SELECT * FROM review_states").get();
    const logs = fixture.sqlite.prepare("SELECT answered_at FROM review_log ORDER BY card_index").all();
    expect(state).toMatchObject({ last_review: Date.parse(newer.answeredAt!), total_count: 3 });
    expect(logs).toEqual([delayed, newer, older].map(({ answeredAt }) => ({ answered_at: Date.parse(answeredAt!) })));

    expect(await submitReview(fixture.env.DB, 1, older, new Date("2026-09-09T12:00:00.000Z"))).toEqual(olderResponse);
    expect(fixture.sqlite.prepare("SELECT * FROM review_states").get()).toEqual(state);
    expect(fixture.sqlite.prepare("SELECT answered_at FROM review_log ORDER BY card_index").all()).toEqual(logs);
  });

  it("accepts legacy and old timestamps, clamps small skew, and rejects bad future time", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const receivedAt = new Date("2026-09-08T12:00:00.000Z");
    const base = { sessionId: "validation", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 1_000, mode: "lesson" } as const;
    expect(parseReviewRequest(base, receivedAt)).toEqual(base);
    expect(parseReviewRequest({ ...base, answeredAt: "2020-01-01T00:00:00.000Z" }, receivedAt)).not.toBeNull();
    expect(parseReviewRequest({ ...base, answeredAt: "2026-09-08T21:00:00+09:00" }, receivedAt)).not.toBeNull();
    expect(parseReviewRequest({ ...base, answeredAt: "not-a-date" }, receivedAt)).toBeNull();
    expect(parseReviewRequest({ ...base, answeredAt: "1969-12-31T23:59:59.999Z" }, receivedAt)).toBeNull();
    expect(parseReviewRequest({ ...base, answeredAt: "2026-09-08" }, receivedAt)).toBeNull();
    expect(parseReviewRequest({ ...base, answeredAt: "2026-02-30T00:00:00.000Z" }, receivedAt)).toBeNull();
    expect(parseReviewRequest({ ...base, answeredAt: new Date(receivedAt.getTime() + 5 * 60_000 + 1).toISOString() }, receivedAt)).toBeNull();

    await submitReview(fixture.env.DB, 1, base, receivedAt);
    const skewed = parseReviewRequest({ ...base, sessionId: "validation-skew", characterKey: "大", answeredAt: new Date(receivedAt.getTime() + 4 * 60_000).toISOString() }, receivedAt)!;
    await submitReview(fixture.env.DB, 1, skewed, receivedAt);
    expect(fixture.sqlite.prepare("SELECT answered_at FROM review_log ORDER BY id").all()).toEqual([
      { answered_at: receivedAt.getTime() },
      { answered_at: receivedAt.getTime() },
    ]);
  });

  it("uses each compound member's nondecreasing schedule time but logs one event time", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const inserted = fixture.sqlite.prepare("INSERT INTO words (track, glyph, reading, level, level_ord, source_url) VALUES ('kr', '學校', '학교', '8급', 1, 'https://example.test/word')").run();
    const wordId = Number(inserted.lastInsertRowid);
    for (const [position, key] of ["學", "校"].entries()) {
      fixture.sqlite.prepare("INSERT INTO word_members (word_id, character_id, position) SELECT ?, id, ? FROM characters WHERE key = ?").run(wordId, position, key);
    }
    const members = fixture.sqlite.prepare("SELECT character_id FROM word_members WHERE word_id = ? ORDER BY position").all(wordId) as Array<{ character_id: number }>;
    const eventTime = Date.parse("2026-09-07T00:00:00.000Z");
    const laterTime = Date.parse("2026-09-08T00:00:00.000Z");
    const insertState = fixture.sqlite.prepare("INSERT INTO review_states VALUES (1, ?, 'kr', 2, 5, 1, 2, 0, 2, 0, 2, ?, ?, 1, 1)");
    insertState.run(members[0].character_id, eventTime - DAY, eventTime - DAY);
    insertState.run(members[1].character_id, laterTime, laterTime);

    await submitReview(fixture.env.DB, 1, {
      sessionId: "timed-word", cardIndex: 0, characterKey: "學", wordId, track: "kr",
      correct: true, skipped: false, elapsedMs: 1_000, mode: "review", answeredAt: new Date(eventTime).toISOString(),
    }, new Date("2026-09-09T00:00:00.000Z"));

    expect(fixture.sqlite.prepare("SELECT answered_at FROM review_log WHERE session_id = 'timed-word' ORDER BY character_id").all()).toEqual([
      { answered_at: eventTime },
      { answered_at: eventTime },
    ]);
    expect(fixture.sqlite.prepare("SELECT character_id, last_review FROM review_states WHERE track = 'kr' AND character_id IN (?, ?) ORDER BY character_id").all(members[0].character_id, members[1].character_id)).toEqual([
      { character_id: members[0].character_id, last_review: eventTime },
      { character_id: members[1].character_id, last_review: laterTime },
    ].sort((a, b) => a.character_id - b.character_id));
  });

  it("starts a level review outside the due queue and updates real FSRS state", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = Date.now();
    fixture.sqlite.prepare(`
      INSERT INTO review_states (
        character_id, track, stability, difficulty, elapsed_days, scheduled_days,
        learning_steps, reps, lapses, state, last_review, due, correct_count, total_count
      )
      SELECT c.id, 'kr', 30, 5, 1, 30, 0, 3, 0, 2, ?, ?, 3, 3
      FROM characters c JOIN character_tracks ct ON ct.character_id = c.id
      WHERE ct.track = 'kr' AND ct.level_ord = 1
    `).run(now - DAY, now + 30 * DAY);

    const startResponse = await post("/api/session/start", { mode: "level-review", tracks: ["kr"], levelOrd: 1, limit: 8 }, fixture.env);
    expect(startResponse.status).toBe(200);
    const session = await startResponse.json() as StartSessionResponse;
    expect(session.cards).toHaveLength(8);
    expect(session.cards.every((card) => card.track === "kr" && card.levelOrd === 1)).toBe(true);

    const card = session.cards[0];
    const before = fixture.sqlite.prepare(`
      SELECT rs.correct_count, rs.total_count, rs.due
      FROM review_states rs JOIN characters c ON c.id = rs.character_id
      WHERE c.key = ? AND rs.track = 'kr'
    `).get(card.characterKey) as { correct_count: number; total_count: number; due: number };
    const answerResponse = await post("/api/reviews", { sessionId: session.sessionId, cardIndex: 0, characterKey: card.characterKey, track: "kr", correct: true, skipped: false, elapsedMs: 1_000, mode: "level-review" }, fixture.env);
    expect(answerResponse.status).toBe(200);
    const after = fixture.sqlite.prepare(`
      SELECT rs.correct_count, rs.total_count, rs.due
      FROM review_states rs JOIN characters c ON c.id = rs.character_id
      WHERE c.key = ? AND rs.track = 'kr'
    `).get(card.characterKey) as typeof before;
    expect(after).toMatchObject({ correct_count: before.correct_count + 1, total_count: before.total_count + 1 });
    expect(after.due).not.toBe(before.due);
    expect(fixture.sqlite.prepare("SELECT mode FROM review_log WHERE session_id = ?").get(session.sessionId)).toEqual({ mode: "level-review" });

    const endedAt = new Date().toISOString();
    expect((await post("/api/sessions", { mode: "level-review", startedAt: endedAt, endedAt, answered: 1, correct: 1, skipped: 0, bestCombo: 1, xp: 10 }, fixture.env)).status).toBe(200);
    expect(fixture.sqlite.prepare("SELECT mode FROM sessions ORDER BY id DESC LIMIT 1").get()).toEqual({ mode: "level-review" });
  });

  it("logs placement without creating state and returns ordered, uncapped due totals", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await post("/api/reviews", { sessionId: "placement", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 2_000, mode: "placement" }, fixture.env);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log").get()).toEqual({ count: 1 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_states").get()).toEqual({ count: 0 });

    const ids = fixture.sqlite.prepare("SELECT id, key FROM characters ORDER BY id LIMIT 2").all() as Array<{ id: number; key: string }>;
    const insert = fixture.sqlite.prepare("INSERT INTO review_states VALUES (1, ?, 'kr', 2, 5, 1, 2, 0, 2, 0, 2, ?, ?, 1, 1)");
    insert.run(ids[0].id, Date.now() - DAY, Date.now() - DAY * 3);
    insert.run(ids[1].id, Date.now() - DAY, Date.now() - DAY);
    const dueResponse = await routeApiRequest(new Request("https://test/api/reviews/due?tracks=kr&limit=1"), fixture.env);
    const due = await dueResponse.json() as DueReviewsResponse;
    expect(due.total).toBe(2);
    expect(due.cards).toHaveLength(1);
    expect(due.cards[0].characterKey).toBe(ids[0].key);
  });

  it("schedules every compound constituent once for one submitted card", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const inserted = fixture.sqlite.prepare("INSERT INTO words (track, glyph, reading, level, level_ord, source_url) VALUES ('kr', '學校', '학교', '8급', 1, 'https://ko.wiktionary.org/w/index.php?title=학교&oldid=4219407')").run();
    const wordId = Number(inserted.lastInsertRowid);
    fixture.sqlite.prepare("INSERT INTO word_members (word_id, character_id, position) SELECT ?, id, ? FROM characters WHERE key = ?")
      .run(wordId, 0, "學");
    fixture.sqlite.prepare("INSERT INTO word_members (word_id, character_id, position) SELECT ?, id, ? FROM characters WHERE key = ?")
      .run(wordId, 1, "校");
    const input: SubmitReviewRequest = { sessionId: "word", cardIndex: 3, characterKey: "學", wordId, track: "kr", correct: true, skipped: false, elapsedMs: 1_200, mode: "lesson" };
    expect((await post("/api/reviews", input, fixture.env)).status).toBe(404);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_states").get()).toEqual({ count: 0 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log").get()).toEqual({ count: 0 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_submissions").get()).toEqual({ count: 0 });

    const members = fixture.sqlite.prepare("SELECT character_id FROM word_members WHERE word_id = ? ORDER BY position").all(wordId) as Array<{ character_id: number }>;
    const insertState = fixture.sqlite.prepare("INSERT INTO review_states VALUES (1, ?, 'kr', 2, 5, 1, 2, 0, 2, 0, 2, 1, 0, 1, 1)");
    for (const member of members) insertState.run(member.character_id);
    expect((await post("/api/reviews", input, fixture.env)).status).toBe(200);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_states").get()).toEqual({ count: 2 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log WHERE session_id = 'word' AND card_index = 3").get()).toEqual({ count: 2 });
    const statesAfterSubmission = fixture.sqlite.prepare("SELECT character_id, correct_count, total_count FROM review_states ORDER BY character_id").all();
    expect(statesAfterSubmission).toEqual(members.map(({ character_id }) => ({ character_id, correct_count: 2, total_count: 2 })).sort((a, b) => a.character_id - b.character_id));

    expect((await post("/api/reviews", input, fixture.env)).status).toBe(200);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log WHERE session_id = 'word' AND card_index = 3").get()).toEqual({ count: 2 });
    expect(fixture.sqlite.prepare("SELECT character_id, correct_count, total_count FROM review_states ORDER BY character_id").all()).toEqual(statesAfterSubmission);
    expect((await post("/api/reviews", { ...input, sessionId: "forged-word", characterKey: "金" }, fixture.env)).status).toBe(404);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log").get()).toEqual({ count: 2 });

    const stats = await (await routeApiRequest(new Request("https://test/api/stats"), fixture.env)).json() as { answered: number; calendar: Array<{ count: number }> };
    expect(stats.answered).toBe(1);
    expect(stats.calendar.reduce((total, day) => total + day.count, 0)).toBe(1);
  });

  it.each([
    { track: "jp" as const, glyph: "学校", reading: "がっこう", level: "N5", source: "https://ja.wiktionary.org/w/index.php?title=学校&oldid=2215211" },
    { track: "cn" as const, glyph: "学校", reading: "xué xiào", level: "HSK 1", source: "https://zh.wiktionary.org/w/index.php?title=學校&oldid=9870347" },
  ])("schedules both $track compound members in their shared FSRS states", async ({ track, glyph, reading, level, source }) => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const inserted = fixture.sqlite.prepare("INSERT INTO words (track, glyph, reading, level, level_ord, source_url) VALUES (?, ?, ?, ?, 1, ?)").run(track, glyph, reading, level, source);
    const wordId = Number(inserted.lastInsertRowid);
    for (const [position, key] of ["學", "校"].entries()) {
      fixture.sqlite.prepare("INSERT INTO word_members (word_id, character_id, position) SELECT ?, id, ? FROM characters WHERE key = ?").run(wordId, position, key);
    }
    const members = fixture.sqlite.prepare("SELECT character_id FROM word_members WHERE word_id = ? ORDER BY position").all(wordId) as Array<{ character_id: number }>;
    const insertState = fixture.sqlite.prepare(`
      INSERT INTO review_states
        (character_id, track, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, due, correct_count, total_count)
      VALUES (?, ?, 2, 5, 1, 2, 0, 2, 0, 2, 1, 0, 1, 1)
    `);
    for (const member of members) insertState.run(member.character_id, track);

    const input: SubmitReviewRequest = { sessionId: `${track}-word`, cardIndex: 3, characterKey: "學", wordId, track, correct: true, skipped: false, elapsedMs: 1_200, mode: "review" };
    expect((await post("/api/reviews", input, fixture.env)).status).toBe(200);
    expect(fixture.sqlite.prepare("SELECT character_id, track, correct_count FROM review_states WHERE track = ? ORDER BY character_id").all(track)).toEqual(
      members.map(({ character_id }) => ({ character_id, track, correct_count: 2 })).sort((a, b) => a.character_id - b.character_id),
    );
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log WHERE session_id = ? AND track = ?").get(`${track}-word`, track)).toEqual({ count: 2 });
  });

  it("keeps submitted attempts distinct from legacy log identities", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const characters = fixture.sqlite.prepare("SELECT id, key FROM characters ORDER BY id LIMIT 2").all() as Array<{ id: number; key: string }>;
    fixture.sqlite.prepare(`
      INSERT INTO review_log
        (character_id, track, rating, answered_at, correct, elapsed_ms, scheduled_days_before, scheduled_days_after, mode, session_id, card_index, skipped)
      VALUES (?, 'kr', 1, ?, 0, 1, 0, 0, 'lesson', NULL, NULL, 1)
    `).run(characters[0].id, Date.now());
    expect((await post("/api/reviews", { sessionId: "log", cardIndex: 1, characterKey: characters[1].key, track: "kr", correct: false, skipped: true, elapsedMs: 1, mode: "lesson" }, fixture.env)).status).toBe(200);

    const stats = await (await routeApiRequest(new Request("https://test/api/stats"), fixture.env)).json() as { answered: number; skipped: number; calendar: Array<{ count: number }> };
    expect(stats).toMatchObject({ answered: 2, skipped: 2 });
    expect(stats.calendar.reduce((total, day) => total + day.count, 0)).toBe(2);
  });

  it("records skips separately and rejects correct skips", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    await post("/api/reviews", { sessionId: "wrong", cardIndex: 0, characterKey: "金", track: "kr", correct: false, skipped: false, elapsedMs: 1, mode: "lesson" }, fixture.env);
    await post("/api/reviews", { sessionId: "skip", cardIndex: 0, characterKey: "大", track: "kr", correct: false, skipped: true, elapsedMs: 999_999, mode: "lesson" }, fixture.env);
    const rows = fixture.sqlite.prepare("SELECT rating, correct, skipped, scheduled_days_after FROM review_log ORDER BY id").all();

    expect(rows).toEqual([
      { rating: 1, correct: 0, skipped: 0, scheduled_days_after: 0 },
      { rating: 1, correct: 0, skipped: 1, scheduled_days_after: 0 },
    ]);
    expect((await post("/api/reviews", { sessionId: "invalid", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: true, elapsedMs: 1, mode: "lesson" }, fixture.env)).status).toBe(400);
    const stats = await (await routeApiRequest(new Request("https://test/api/stats"), fixture.env)).json();
    expect(stats).toMatchObject({ answered: 2, skipped: 1, skipRate: 50 });
  });

  it("computes XP and streaks across a day boundary", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = new Date("2026-08-29T12:00:00Z");
    for (const endedAt of ["2026-08-27T12:00:00Z", "2026-08-28T12:00:00Z"]) {
      await createSession(fixture.env.DB, 1, { mode: "lesson", startedAt: endedAt, endedAt, answered: 1, correct: 1, skipped: 0, bestCombo: 1, xp: 10 }, now);
    }
    const profile = await createSession(fixture.env.DB, 1, { mode: "review", startedAt: now.toISOString(), endedAt: now.toISOString(), answered: 2, correct: 1, skipped: 1, bestCombo: 1, xp: 12 }, now);
    expect(profile).toMatchObject<Partial<ProfileResponse>>({ xp: 32, todayXp: 12, streak: 3, longestStreak: 3 });
    expect(fixture.sqlite.prepare("SELECT skipped FROM sessions ORDER BY id DESC LIMIT 1").get()).toEqual({ skipped: 1 });
  });

  it("credits keyed summaries once across sequential, concurrent, and profile-scoped retries", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const now = new Date("2026-09-08T00:00:00.000Z");
    const summary = {
      sessionId: "lost-response",
      mode: "lesson",
      startedAt: now.toISOString(),
      endedAt: now.toISOString(),
      answered: 2,
      correct: 2,
      skipped: 0,
      bestCombo: 2,
      xp: 25,
    } as CreateSessionRequest & { sessionId: string };

    await createSession(fixture.env.DB, 1, summary, now);
    const replayed = await createSession(fixture.env.DB, 1, summary, now);
    expect(replayed.xp).toBe(25);

    const concurrent = { ...summary, sessionId: "concurrent" };
    await Promise.all([
      createSession(fixture.env.DB, 1, concurrent, now),
      createSession(fixture.env.DB, 1, concurrent, now),
    ]);
    expect(fixture.sqlite.prepare("SELECT xp FROM profile WHERE id = 1").get()).toEqual({ xp: 50 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM sessions WHERE profile_id = 1").get()).toEqual({ count: 2 });

    const secondProfileId = Number(fixture.sqlite.prepare("INSERT INTO profile (name) VALUES ('둘')").run().lastInsertRowid);
    const second = await createSession(fixture.env.DB, secondProfileId, concurrent, now);
    expect(second.xp).toBe(25);
    expect(fixture.sqlite.prepare("SELECT profile_id, client_session_id FROM sessions WHERE client_session_id = 'concurrent' ORDER BY profile_id").all()).toEqual([
      { profile_id: 1, client_session_id: "concurrent" },
      { profile_id: secondProfileId, client_session_id: "concurrent" },
    ]);
  });

  it("rejects malformed review, batch, due, and session inputs", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    expect((await post("/api/reviews", { sessionId: "x" }, fixture.env)).status).toBe(400);
    expect((await post("/api/reviews/batch", [], fixture.env)).status).toBe(400);
    expect((await routeApiRequest(new Request("https://test/api/reviews/due?tracks=xx&limit=-1"), fixture.env)).status).toBe(400);
    expect((await post("/api/sessions", { mode: "lesson", startedAt: "nope" }, fixture.env)).status).toBe(400);
    const validSession = { mode: "lesson", startedAt: new Date(0).toISOString(), endedAt: new Date(0).toISOString(), answered: 1, correct: 1, skipped: 0, bestCombo: 1, xp: 0 };
    expect((await post("/api/sessions", { ...validSession, sessionId: "" }, fixture.env)).status).toBe(400);
    expect((await post("/api/sessions", { ...validSession, sessionId: "x".repeat(129) }, fixture.env)).status).toBe(400);
    expect((await post("/api/sessions", { mode: "lesson", startedAt: new Date(0).toISOString(), endedAt: new Date(0).toISOString(), answered: 1, correct: 0, skipped: 2, bestCombo: 0, xp: 0 }, fixture.env)).status).toBe(400);
    expect((await post("/api/sessions", { mode: "lesson", startedAt: new Date(0).toISOString(), endedAt: new Date(0).toISOString(), answered: 1, correct: 1, skipped: 1, bestCombo: 0, xp: 0 }, fixture.env)).status).toBe(400);
  });

  it("keeps four compound reviews within one D1 request budget and idempotent", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const inserted = fixture.sqlite.prepare("INSERT INTO words (track, glyph, reading, level, level_ord, source_url) VALUES ('kr', '學校', '학교', '8급', 1, 'https://example.test/word')").run();
    const wordId = Number(inserted.lastInsertRowid);
    for (const [position, key] of ["學", "校"].entries()) {
      fixture.sqlite.prepare("INSERT INTO word_members (word_id, character_id, position) SELECT ?, id, ? FROM characters WHERE key = ?").run(wordId, position, key);
    }
    fixture.sqlite.prepare(`
      INSERT INTO review_states
        (character_id, track, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, due, correct_count, total_count)
      SELECT character_id, 'kr', 2, 5, 1, 2, 0, 2, 0, 2, 1, 0, 1, 1 FROM word_members WHERE word_id = ?
    `).run(wordId);
    const inputs = Array.from({ length: 4 }, (_, cardIndex): SubmitReviewRequest => ({
      sessionId: "word-batch", cardIndex, characterKey: "學", wordId, track: "kr",
      correct: cardIndex % 2 === 0, skipped: false, elapsedMs: cardIndex + 1, mode: "review",
    }));

    fixture.budget.bindingCalls = 0;
    fixture.budget.statements = 0;
    const accepted = await post("/api/reviews/batch", inputs, fixture.env);
    expect(accepted.status).toBe(200);
    expect(fixture.budget).toEqual({ bindingCalls: 21, statements: 37 });
    expect(fixture.sqlite.prepare("SELECT DISTINCT card_index FROM review_log WHERE session_id = 'word-batch' ORDER BY card_index").all()).toEqual(inputs.map(({ cardIndex }) => ({ card_index: cardIndex })));
    const states = fixture.sqlite.prepare("SELECT * FROM review_states ORDER BY character_id").all();

    fixture.budget.bindingCalls = 0;
    fixture.budget.statements = 0;
    expect((await post("/api/reviews/batch", inputs, fixture.env)).status).toBe(200);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log WHERE session_id = 'word-batch'").get()).toEqual({ count: 8 });
    expect(fixture.sqlite.prepare("SELECT * FROM review_states ORDER BY character_id").all()).toEqual(states);
    expect(fixture.budget).toEqual({ bindingCalls: 5, statements: 5 });
  });

  it("rejects an oversized review batch before writing anything", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const input: SubmitReviewRequest = { sessionId: "oversized", cardIndex: 0, characterKey: "金", track: "kr", correct: true, skipped: false, elapsedMs: 1, mode: "review" };
    const rejected = await post("/api/reviews/batch", Array.from({ length: 5 }, (_, cardIndex) => ({ ...input, cardIndex })), fixture.env);

    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error: { code: "invalid_review_batch", message: "body must be an array of 1 to 4 reviews" } });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_log").get()).toEqual({ count: 0 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_states").get()).toEqual({ count: 0 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM review_submissions").get()).toEqual({ count: 0 });
  });
});

describe("conversation attempts", () => {
  const databases: DatabaseSync[] = [];
  afterEach(() => { for (const database of databases.splice(0)) database.close(); });

  it("caps grades, schedules separate say and hear states, and ignores replayed attempts", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const say = conversationChunk(fixture.sqlite, "say");
    const hear = Number(fixture.sqlite.prepare(`
      INSERT INTO conv_chunks (unit_id, ord, ja, kana, ko_cue, register, role, source_kind, source_ref, audio_key)
      VALUES (?, 2, '聞こえますか', 'きこえますか', '들리는지 묻기', 'polite', 'hear', 'corpus', 'Tatoeba #2', 'jp/c/hear.mp3')
    `).run(say.unitId).lastInsertRowid);
    const attempts: SubmitConversationAttemptRequest[] = [
      { clientAttemptId: "hinted", chunkId: say.chunkId, role: "say", grade: "easy", hints: 2, answeredAt: 1_800_000_000_000 },
      { clientAttemptId: "heard", chunkId: hear, role: "hear", grade: "easy", replays: 3, answeredAt: 1_800_000_000_001 },
    ];

    expect(parseConversationAttempt({ ...attempts[0], answeredAt: 1_800_000_000_000 }, 1_800_000_000_000)).toEqual(attempts[0]);
    expect(await submitConversationAttemptBatch(fixture.env.DB, 1, attempts, new Date(1_800_000_000_100))).toEqual([{ grade: "hard" }, { grade: "hard" }]);
    const before = fixture.sqlite.prepare("SELECT * FROM conv_chunk_states ORDER BY role").all();
    expect(fixture.sqlite.prepare("SELECT role, grade FROM conv_attempts ORDER BY client_attempt_id").all()).toEqual([
      { role: "hear", grade: 2 },
      { role: "say", grade: 2 },
    ]);

    await submitConversationAttemptBatch(fixture.env.DB, 1, attempts, new Date(1_800_000_000_100));
    expect(fixture.sqlite.prepare("SELECT * FROM conv_chunk_states ORDER BY role").all()).toEqual(before);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM conv_attempts").get()).toEqual({ count: 2 });
  });

  it("treats concurrent duplicate client attempt IDs as idempotent", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const { chunkId } = conversationChunk(fixture.sqlite);
    const input: SubmitConversationAttemptRequest = { clientAttemptId: "duplicate-race", chunkId, role: "say", grade: "good", answeredAt: 1_700_000_000_000 };

    const responses = await Promise.all([post("/api/conv/attempts", [input], fixture.env), post("/api/conv/attempts", [input], fixture.env)]);

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM conv_attempts").get()).toEqual({ count: 1 });
    expect(fixture.sqlite.prepare("SELECT reps FROM conv_chunk_states").get()).toEqual({ reps: 1 });
  });

  it("retries a stale chunk-state schedule once", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const { chunkId } = conversationChunk(fixture.sqlite);
    fixture.sqlite.prepare(`INSERT INTO conv_chunk_states (profile_id, chunk_id, role, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, due, correct_count, total_count) VALUES (1, ?, 'say', 10, 5, 1, 2, 0, 1, 0, 2, 1, 1800000010000, 1, 1)`).run(chunkId);
    const database = fixture.env.DB;
    const racingDb = Object.create(database) as D1Database;
    let raced = false;
    racingDb.batch = async <T>(statements: D1PreparedStatement[]) => {
      if (!raced) {
        raced = true;
        fixture.sqlite.prepare("UPDATE conv_chunk_states SET reps = reps + 1 WHERE chunk_id = ?").run(chunkId);
      }
      return database.batch<T>(statements);
    };

    await submitConversationAttemptBatch(racingDb, 1, [{ clientAttemptId: "stale-reps", chunkId, role: "say", grade: "good", answeredAt: 1_800_000_000_000 }], new Date(1_800_000_000_100));

    expect(fixture.sqlite.prepare("SELECT reps FROM conv_chunk_states WHERE chunk_id = ?").get(chunkId)).toEqual({ reps: 3 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM conv_attempts").get()).toEqual({ count: 1 });
  });

  it("rolls back the attempt on repeated conflicts and accepts an outbox retry", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const { chunkId } = conversationChunk(fixture.sqlite);
    const input = { clientAttemptId: "repeated-conflict", chunkId, role: "say", grade: "good", answeredAt: 1_800_000_000_000 } satisfies SubmitConversationAttemptRequest;
    const now = new Date(1_800_000_000_100);
    await submitConversationAttemptBatch(fixture.env.DB, 1, [{ ...input, clientAttemptId: "first" }], now);
    const database = fixture.env.DB;
    const racingDb = Object.create(database) as D1Database;
    racingDb.batch = async <T>(statements: D1PreparedStatement[]) => {
      fixture.sqlite.prepare("UPDATE conv_chunk_states SET reps = reps + 1 WHERE chunk_id = ?").run(chunkId);
      return database.batch<T>(statements);
    };
    await expect(submitConversationAttemptBatch(racingDb, 1, [input], now)).rejects.toThrow(ScheduleConflict);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM conv_attempts WHERE client_attempt_id = ?").get(input.clientAttemptId)).toEqual({ count: 0 });
    await submitConversationAttemptBatch(database, 1, [input], now);
    expect(fixture.sqlite.prepare("SELECT reps FROM conv_chunk_states WHERE chunk_id = ?").get(chunkId)).toEqual({ reps: 4 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM conv_attempts WHERE client_attempt_id = ?").get(input.clientAttemptId)).toEqual({ count: 1 });
  });

  it("rejects oversized batches before writing conversation attempts", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const { chunkId } = conversationChunk(fixture.sqlite);
    const input: SubmitConversationAttemptRequest = { clientAttemptId: "oversized", chunkId, role: "say", grade: "good", answeredAt: 1_800_000_000_000 };
    const response = await post("/api/conv/attempts", Array.from({ length: 5 }, (_, index) => ({ ...input, clientAttemptId: `${input.clientAttemptId}-${index}` })), fixture.env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "invalid_conversation_attempt_batch", message: "body must be an array of 1 to 4 attempts" } });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM conv_attempts").get()).toEqual({ count: 0 });
  });

  it("records roleplay without rescheduling unless missed", async () => {
    const fixture = setup(); databases.push(fixture.sqlite);
    const { chunkId } = conversationChunk(fixture.sqlite);
    const due = 1_800_000_010_000;
    fixture.sqlite.prepare(`INSERT INTO conv_chunk_states (profile_id, chunk_id, role, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, due, correct_count, total_count) VALUES (1, ?, 'say', 10, 5, 1, 2, 0, 2, 0, 2, 1, ?, 2, 2)`).run(chunkId, due);
    await submitConversationAttemptBatch(fixture.env.DB, 1, [{ clientAttemptId: "roleplay-good", chunkId, role: "say", grade: "good", loop: "roleplay", answeredAt: 1_800_000_000_000 }], new Date(1_800_000_000_100));
    expect(fixture.sqlite.prepare("SELECT due, reps FROM conv_chunk_states WHERE chunk_id = ?").get(chunkId)).toEqual({ due, reps: 2 });
    await submitConversationAttemptBatch(fixture.env.DB, 1, [{ clientAttemptId: "roleplay-miss", chunkId, role: "say", grade: "again", loop: "roleplay", answeredAt: 1_800_000_000_001 }], new Date(1_800_000_000_100));
    expect(fixture.sqlite.prepare("SELECT due, reps FROM conv_chunk_states WHERE chunk_id = ?").get(chunkId)).toEqual({ due: 1_800_000_000_001, reps: 2 });
  });
});

const DAY = 86_400_000;

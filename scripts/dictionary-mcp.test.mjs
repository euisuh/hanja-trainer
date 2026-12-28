import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { execPath } from "node:process";
import { test } from "node:test";
import { URL, fileURLToPath } from "node:url";
import { dictionaryServer } from "./dictionary-mcp.mjs";

test("the stdio server negotiates MCP and advertises three read-only tools", () => {
  const output = execFileSync(execPath, [fileURLToPath(new URL("./dictionary-mcp.mjs", import.meta.url))], {
    encoding: "utf8",
    input: [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ].map((message) => JSON.stringify(message) + "\n").join(""),
  });
  const [init, list] = output.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(list.id, 2);
  assert.deepEqual(list.result.tools.map(({ name }) => name), ["lookup_reading", "compounds", "level_list"]);
  assert.ok(list.result.tools.every(({ annotations }) => annotations.readOnlyHint));
});

test("dictionary tools use bounded inputs, encoded URLs and preserve sources", async () => {
  const calls = [];
  const fixture = { characters: [{ key: "學" }], sourceUrl: "https://example.test/source" };
  const handle = dictionaryServer("https://dictionary.example", async (url) => {
    calls.push(url);
    return globalThis.Response.json(fixture);
  });
  const call = (name, args) => handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

  const response = await call("lookup_reading", { reading: "がく" });
  assert.deepEqual(JSON.parse(response.result.content[0].text), { source: calls[0].href, data: fixture });
  assert.equal(calls[0].searchParams.get("reading"), "がく");
  await call("compounds", { key: "學" });
  assert.equal(calls[1].pathname, "/api/v1/characters/%E5%AD%B8/compounds");
  await call("level_list", { track: "jp", level: "N5", after: "日" });
  assert.equal(calls[2].searchParams.get("after"), "日");
  assert.equal((await call("level_list", { track: "jp", level: "N5", after: "日".repeat(17) })).error.code, -32602);
  assert.equal((await call("compounds", { key: "../settings" })).error.code, -32602);
  assert.equal((await call("compounds", { key: "\uD800" })).error.code, -32602);
  assert.equal(calls.length, 3);
});

test("a local snapshot serves all three tools without contacting the API", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "hanja-mcp-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const snapshot = join(directory, "cjk-v1.json");
  writeFileSync(snapshot, JSON.stringify({
    schemaVersion: 1,
    characters: [
      { key: "學", meaningEn: "learn", tracks: [
        { track: "jp", glyph: "学", jlpt: "N5", on: "ガク", kun: "まな-ぶ" },
        { track: "kr", glyph: "學", level: "8급", reading: "배울 학" },
        { track: "cn", glyph: "学", hsk: "HSK 1", pinyin: "xué" },
      ] },
      { key: "梨", meaningEn: "pear", tracks: [{ track: "jp", glyph: "梨", jlpt: "N1", on: null, kun: "なし" }] },
    ],
    words: [{ track: "jp", glyph: "学校", reading: "がっこう", level: "N5", levelOrd: 1, sourceUrl: "https://example.test/school", members: ["學"] }],
  }));
  const calls = [
    ["lookup_reading", { reading: "ガク" }],
    ["lookup_reading", { reading: "학" }],
    ["lookup_reading", { reading: "xue2" }],
    ["lookup_reading", { reading: "なし" }],
    ["compounds", { key: "學" }],
    ["level_list", { track: "jp", level: "N5" }],
    ["level_list", { track: "jp", level: "N5", after: "學" }],
  ];
  const output = execFileSync(execPath, [fileURLToPath(new URL("./dictionary-mcp.mjs", import.meta.url))], {
    encoding: "utf8",
    env: { HANJA_DATASET_PATH: snapshot, HANJA_API_ORIGIN: "http://127.0.0.1:1" },
    input: calls.map(([name, args], id) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n").join(""),
  });
  const results = output.trim().split("\n").map((line) => JSON.parse(JSON.parse(line).result.content[0].text));
  assert.ok(results.every(({ source }) => source === "cjk-v1.json"));
  assert.deepEqual(results.slice(0, 4).map(({ data }) => data.characters[0].key), ["學", "學", "學", "梨"]);
  assert.equal(results[4].data.compounds[0].sourceUrl, "https://example.test/school");
  assert.deepEqual(results[5].data, { characters: [{ key: "學", meaningEn: "learn", glyph: "学" }], nextAfter: null });
  assert.deepEqual(results[6].data, { characters: [], nextAfter: null });
});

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

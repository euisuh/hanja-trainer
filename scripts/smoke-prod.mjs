import assert from "node:assert/strict";
import { argv } from "node:process";
import { URL } from "node:url";

const origin = argv[2] ?? "https://hanja.uiseoya.com";

async function check(path, contentType, init) {
  const response = await globalThis.fetch(new URL(path, origin), {
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(15_000),
    ...init,
  });
  assert.ok(response.ok, `${path}: HTTP ${response.status}`);
  assert.match(response.headers.get("content-type") ?? "", contentType, path);
  globalThis.console.log(`${path}: HTTP ${response.status}`);
  return response;
}

await check("/", /text\/html/u);
await check("/detail/一", /text\/html/u);
const character = await check("/api/v1/characters/學", /application\/json/u);
assert.equal(character.headers.get("access-control-allow-origin"), "*");
assert.equal((await character.json()).key, "學");
const spec = await check("/api/v1/openapi.yaml", /yaml|text\/plain|octet-stream/u);
assert.equal(spec.headers.get("access-control-allow-origin"), "*");
assert.match(await spec.text(), /^openapi:/mu);
const demo = await check("/embed/", /text\/html/u);
const demoHtml = await demo.text();
assert.match(demoHtml, /src="\.\/hanja-card\.js"/u);
assert.equal((demoHtml.match(/<hanja-card key=/gu) ?? []).length, 3);
const embed = await check("/embed/hanja-card.js", /javascript/u);
assert.equal(embed.headers.get("access-control-allow-origin"), "*");
assert.match(await embed.text(), /customElements\.define/u);
const dataset = await check("/datasets/cjk-v1.json", /application\/json/u);
assert.equal((await dataset.json()).schemaVersion, 1);
const guest = await check("/api/demo/session", /application\/json/u, { method: "POST" });
assert.equal((await guest.json()).demo, true);
assert.match(guest.headers.get("set-cookie") ?? "", /hanja_session=/u);

import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("embeds character readings as text without sending credentials", async (t) => {
  const { window } = new JSDOM('<hanja-card key="學"></hanja-card>');
  t.after(() => window.close());
  for (const name of ["HTMLElement", "customElements", "document"]) {
    Object.defineProperty(globalThis, name, { value: window[name], configurable: true });
    t.after(() => { delete globalThis[name]; });
  }
  const fetch = t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    json: async () => ({
      key: "學", meaningEn: "<img src=x>",
      tracks: [
        { track: "kr", glyph: "學", reading: "학" },
        { track: "jp", glyph: "学", on: "ガク", kun: "まなぶ" },
        { track: "cn", glyph: "学", pinyin: "xué" },
      ],
    }),
  }));
  await import("./hanja-card.js");
  const { shadowRoot } = window.document.querySelector("hanja-card");
  assert.equal(fetch.mock.calls[0].arguments[0].pathname, "/api/v1/characters/%E5%AD%B8");
  assert.equal(fetch.mock.calls[0].arguments[1].credentials, "omit");
  assert.equal(shadowRoot.querySelector("img"), null);
  assert.deepEqual([...shadowRoot.querySelectorAll("dd")].map((reading) => [reading.lang, reading.textContent]), [
    ["ko", "學 · 학"], ["ja", "学 · ガク / まなぶ"], ["zh", "学 · xué"],
  ]);
});

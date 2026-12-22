import assert from "node:assert/strict";
import test from "node:test";
import { exportCjk } from "./export-cjk.ts";

test("exports a multilingual dataset with resolvable references and source attribution", () => {
  const data = exportCjk();
  const characters = new Map(data.characters.map((entry) => [entry.key, entry]));
  assert.equal(data.schemaVersion, 1);
  assert.deepEqual(characters.get("一")?.tracks.map(({ track }) => track).sort(), ["cn", "jp", "kr"]);
  assert.ok(Number.isFinite(Date.parse(data.generatedAt)));
  assert.deepEqual(data.licenses.find(({ source }) => source === "KANJIDIC2")?.license, "CC-BY-SA-4.0");
  for (const license of data.licenses) {
    assert.equal(new URL(license.url).protocol, "https:");
    assert.ok(license.applies_to);
  }
  assert.ok(data.sources.includes("Unicode Unihan"));
  assert.ok(data.words.length > 0 && data.sentences.length > 0);
  for (const word of data.words) {
    assert.ok(word.sourceUrl);
    assert.ok(word.members.every((key) => characters.get(key)?.tracks.some(({ track }) => track === word.track)));
  }
  for (const sentence of data.sentences) {
    assert.ok(sentence.source);
    assert.ok(characters.get(sentence.characterKey)?.tracks.some(({ track }) => track === sentence.track));
  }
});

test("generates separate Anki decks and Pleco flashcards with source licenses", async () => {
  const { flashcardFiles } = await import("./export-flashcards.ts");
  const files = flashcardFiles(exportCjk());
  const fronts: string[] = [];
  for (const [track, label] of [["kr", "Korean"], ["jp", "Japanese"], ["cn", "Mandarin"]]) {
    const rows = files.get(`cjk-v1-anki-${track}.txt`)?.trimEnd().split("\n") ?? [];
    assert.ok(rows.length > 100);
    assert.ok(rows.some((row) => row.startsWith(`一 (${label})\t`)));
    fronts.push(...rows.slice(5).map((row) => row.split("\t")[0]));
    assert.ok(rows.slice(5).every((row) => row.split("\t").length === 2));
  }
  assert.equal(new Set(fronts).size, fronts.length);
  const pleco = files.get("cjk-v1-pleco.tsv")?.trimEnd().split("\n") ?? [];
  assert.ok(pleco.some((row) => row.startsWith("一\t")));
  assert.ok(pleco.every((row) => row.split("\t").length === 3));
  assert.match(files.get("CJK-SOURCES.md") ?? "", /KANJIDIC2 \(CC-BY-SA-4.0\)/u);
});

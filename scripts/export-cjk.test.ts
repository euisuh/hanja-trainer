import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseSeed } from "./seed.ts";
import { exportCjk, sharedCompounds, soundRules } from "./export-cjk.ts";

test("exports a multilingual dataset with resolvable references and source attribution", () => {
  const data = exportCjk();
  const characters = new Map(data.characters.map((entry) => [entry.key, entry]));
  assert.equal(data.schemaVersion, 1);
  assert.deepEqual(characters.get("一")?.tracks.map(({ track }) => track).sort(), ["cn", "jp", "kr"]);
  const japanese = (key: string) => characters.get(key)?.tracks.find((entry) => entry.track === "jp");
  assert.equal(japanese("峠")?.on, null);
  assert.equal(japanese("梨")?.kun, "なし");
  const mountainPass = japanese("峠");
  assert.ok(mountainPass && !Object.hasOwn(mountainPass, "onMissing"));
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

test("exports versioned track glyph edges with seed provenance", () => {
  const { characters, graph } = exportCjk();
  assert.equal(graph.schemaVersion, 1);
  const edges = new Map(graph.glyphEdges.map((edge) => [`${edge.characterKey}:${edge.track}`, edge]));
  const sources = new Map([...new Set(graph.glyphEdges.map(({ sourceFile }) => sourceFile))]
    .map((file) => [file, new Map(parseSeed(JSON.parse(readFileSync(file, "utf8"))).characters.map((entry) => [entry.key, entry]))]));
  assert.equal(edges.size, graph.glyphEdges.length);
  for (const character of characters) {
    for (const { track, glyph } of character.tracks) {
      const edge = edges.get(`${character.key}:${track}`);
      assert.equal(edge?.glyph, glyph);
      assert.ok(sources.get(edge.sourceFile)?.get(character.key)?.tracks.some((entry) => entry.track === track && entry.glyph === glyph));
    }
  }
  assert.equal(edges.get("學:kr")?.glyph, "學");
  assert.equal(edges.get("學:jp")?.glyph, "学");
  assert.equal(edges.get("學:cn")?.glyph, "学");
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

test("fieldSources names the last seed file for every character key", () => {
  const { characters, fieldSources } = exportCjk();
  assert.deepEqual(Object.keys(fieldSources).sort(), characters.map(({ key }) => key).sort());
  for (const key of ["學", "第"]) {
    const document = parseSeed(JSON.parse(readFileSync(fieldSources[key], "utf8")));
    const winner = document.characters.find((entry) => entry.key === key);
    const exported = characters.find((entry) => entry.key === key);
    assert.equal(exported?.meaningEn, winner?.meaningEn);
    assert.equal(exported?.strokeCount, winner?.strokeCount);
  }
});

test("sharedCompounds groups same-member compounds across tracks", () => {
  const word = (track: "kr" | "jp" | "cn", glyph: string, members: string[]) => ({ track, glyph, reading: "r", level: "L", levelOrd: 1, sourceUrl: "https://x.test/", members });
  const shared = sharedCompounds([word("jp", "勉強", ["勉", "強"]), word("kr", "勉強", ["勉", "強"]), word("jp", "学校", ["學", "校"]), word("jp", "学校", ["學", "校"])]);
  assert.equal(shared.length, 1);
  assert.deepEqual(shared[0].members, ["勉", "強"]);
  assert.deepEqual(shared[0].tracks.map(({ track }) => track), ["jp", "kr"]);
  assert.ok(exportCjk().graph.sharedCompounds.length > 0);
});

test("snapshot is reproducible for one commit and carries a content hash", () => {
  process.env.SOURCE_DATE_EPOCH = "1700000000";
  try {
    const first = exportCjk();
    assert.equal(first.generatedAt, "2023-11-14T22:13:20.000Z");
    assert.match(first.contentHash, /^[0-9a-f]{64}$/u);
    assert.equal(JSON.stringify(exportCjk()), JSON.stringify(first));
  } finally {
    delete process.env.SOURCE_DATE_EPOCH;
  }
});

test("soundRules counts Korean final consonant against the Japanese on'yomi ending", () => {
  const entry = (key: string, reading: string, on: string) => ({ key, meaningEn: "m", meaningKo: "뜻", variants: {}, strokeCount: null, tracks: [
    { track: "kr" as const, glyph: key, reading, level: "8급", levelOrd: 1 },
    { track: "jp" as const, glyph: key, on, kun: null, kanken: "10級", jlpt: "N5", levelOrd: 1 },
  ] });
  const rules = soundRules([entry("學", "배울 학", "ガク"), entry("白", "흰 백", "ハク・ビャク"), entry("山", "메 산", "サン"), entry("日", "날 일", "ニチ・ジツ")]);
  assert.deepEqual(rules.find(({ krCoda }) => krCoda === "ㄱ")?.jpEndings, [{ ending: "ク", count: 2, share: 1 }]);
  assert.deepEqual(rules.find(({ krCoda }) => krCoda === "ㄴ")?.jpEndings, [{ ending: "ン", count: 1, share: 1 }]);
  assert.ok(soundRules(exportCjk().characters).some(({ total }) => total > 100));
});

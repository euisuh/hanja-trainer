import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import type { SeedCharacterEntry, Track } from "../shared/types.ts";
import { parseSeed, parseSentenceSeed, parseWordSeed } from "./seed.ts";

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Seed parsers validate parsed JSON at the file boundary.
function readSeeds<T>(directory: string, parse: (value: unknown) => T): T[] {
  return readdirSync(directory).filter((name) => name.endsWith(".json")).sort()
    .map((name) => parse(JSON.parse(readFileSync(`${directory}/${name}`, "utf8"))));
}

type SeedWord = ReturnType<typeof parseWordSeed>["words"][number];

// Compounds built from the same canonical characters in two or more tracks.
// Readings sit side by side; meanings differ often, so this lists candidates, not claims of equivalence.
export function sharedCompounds(words: SeedWord[]) {
  const groups = new Map<string, { members: string[]; tracks: Array<{ track: Track; glyph: string; reading: string; level: string }> }>();
  for (const { track, glyph, reading, level, members } of words) {
    const id = JSON.stringify(members);
    const group = groups.get(id) ?? { members, tracks: [] };
    group.tracks.push({ track, glyph, reading, level });
    groups.set(id, group);
  }
  return [...groups.values()].filter(({ tracks }) => new Set(tracks.map(({ track }) => track)).size >= 2);
}

const CODAS = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

// How the final consonant of a Sino-Korean reading maps to the last kana of the first Japanese on'yomi,
// counted over characters present in both tracks. Share is the empirical odds, not a linguistic claim.
export function soundRules(characters: SeedCharacterEntry[]) {
  const counts = new Map<string, Map<string, number>>();
  for (const { tracks } of characters) {
    const kr = tracks.find((entry) => entry.track === "kr");
    const jp = tracks.find((entry) => entry.track === "jp");
    const syllable = kr?.track === "kr" ? [...kr.reading.trim()].at(-1) : undefined;
    const on = jp?.track === "jp" ? jp.on?.split("・")[0]?.trim() : undefined;
    const code = syllable?.codePointAt(0);
    if (code === undefined || code < 0xac00 || code > 0xd7a3 || !on || on === "-") continue;
    const coda = CODAS[(code - 0xac00) % 28] || "none";
    // SAFETY: The guard above requires a nonempty reading.
    const ending = [...on].at(-1) as string;
    const endings = counts.get(coda) ?? new Map<string, number>();
    endings.set(ending, (endings.get(ending) ?? 0) + 1);
    counts.set(coda, endings);
  }
  return [...counts].map(([krCoda, endings]) => {
    const total = [...endings.values()].reduce((sum, count) => sum + count, 0);
    return { krCoda, total, jpEndings: [...endings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([ending, count]) => ({ ending, count, share: Math.round((count / total) * 1000) / 1000 })) };
  }).sort((a, b) => b.total - a.total || a.krCoda.localeCompare(b.krCoda));
}

// Commit time (or SOURCE_DATE_EPOCH) keeps the snapshot byte-identical across builds of one commit.
function generatedAt(): string {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch && /^\d+$/u.test(epoch)) return new Date(Number(epoch) * 1000).toISOString();
  try {
    return new Date(execFileSync("git", ["log", "-1", "--format=%cI"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

export function exportCjk() {
  const data = buildCjk();
  // SHA-256 of the snapshot without this field and generatedAt, so consumers can compare content across builds.
  const contentHash = createHash("sha256").update(JSON.stringify({ ...data, generatedAt: "" })).digest("hex");
  return { ...data, contentHash };
}

function buildCjk() {
  const characters = new Map<string, SeedCharacterEntry>();
  // Seed order is last-file-wins for shared fields; record which file won.
  const fieldSources = new Map<string, string>();
  const glyphEdges = new Map<string, { characterKey: string; track: Track; glyph: string; sourceFile: string }>();
  for (const name of readdirSync("data/characters").filter((name) => name.endsWith(".json")).sort()) {
    const sourceFile = `data/characters/${name}`;
    const document = parseSeed(JSON.parse(readFileSync(sourceFile, "utf8")));
    for (const character of document.characters) {
      for (const { track, glyph } of character.tracks) {
        const key = `${character.key}:${track}`;
        const previous = glyphEdges.get(key);
        if (previous && previous.glyph !== glyph) {
          throw new Error(`Conflicting glyphs for ${key} in ${previous.sourceFile} and ${sourceFile}`);
        }
        glyphEdges.set(key, { characterKey: character.key, track, glyph, sourceFile });
      }
      fieldSources.set(character.key, sourceFile);
      const previous = characters.get(character.key);
      if (previous) {
        characters.set(character.key, {
          ...character,
          variants: { ...previous.variants, ...character.variants },
          tracks: [...previous.tracks.filter((track) => !character.tracks.some((entry) => entry.track === track.track)), ...character.tracks],
        });
      } else characters.set(character.key, character);
    }
  }
  const words = readSeeds("data/words", parseWordSeed).flatMap((document) => document.words);
  return {
    schemaVersion: 1,
    generatedAt: generatedAt(),
    licenses: [
      { source: "Unicode Unihan", license: "Unicode-3.0", url: "https://www.unicode.org/license.txt", applies_to: "Sourced character definitions, stroke counts, Mandarin readings and variant mappings" },
      { source: "KANJIDIC2", license: "CC-BY-SA-4.0", url: "https://www.edrdg.org/edrdg/licence.html", applies_to: "Sourced Japanese character dictionary fields" },
      { source: "HanjaDict", license: "MIT", url: "https://github.com/seyoungsong/hanjadict", applies_to: "Sourced Korean character readings and glosses" },
      { source: "profesorm/hsk30", license: "CC-BY-4.0", url: "https://github.com/profesorm/hsk30", applies_to: "Sourced Chinese HSK curriculum membership" },
      { source: "Wiktionary", license: "CC-BY-SA-4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/", applies_to: "Compounds credited to Wiktionary by sourceUrl" },
      { source: "Tatoeba", license: "CC-BY-2.0-FR OR CC0-1.0", url: "https://tatoeba.org/en/terms_of_use", applies_to: "Sentences with a Tatoeba source; follow the sentence link for its exact license and contributor" },
    ],
    sources: readFileSync("data/SOURCES.md", "utf8"),
    characters: [...characters.values()],
    graph: { schemaVersion: 1, glyphEdges: [...glyphEdges.values()], sharedCompounds: sharedCompounds(words), soundRules: soundRules([...characters.values()]) },
    // File whose meaningEn, meaningKo and strokeCount were exported (and seeded) for each key.
    fieldSources: Object.fromEntries(fieldSources),
    words,
    sentences: readSeeds("data/sentences", parseSentenceSeed).flatMap((document) => document.sentences),
  };
}

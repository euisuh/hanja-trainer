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

export function exportCjk() {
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
    generatedAt: new Date().toISOString(),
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
    graph: { schemaVersion: 1, glyphEdges: [...glyphEdges.values()], sharedCompounds: sharedCompounds(words) },
    // File whose meaningEn, meaningKo and strokeCount were exported (and seeded) for each key.
    fieldSources: Object.fromEntries(fieldSources),
    words,
    sentences: readSeeds("data/sentences", parseSentenceSeed).flatMap((document) => document.sentences),
  };
}

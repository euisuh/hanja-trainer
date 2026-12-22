import { readFileSync, readdirSync } from "node:fs";
import type { SeedCharacterEntry } from "../shared/types.ts";
import { parseSeed, parseSentenceSeed, parseWordSeed } from "./seed.ts";

function readSeeds<T>(directory: string, parse: (value: unknown) => T): T[] {
  return readdirSync(directory).filter((name) => name.endsWith(".json")).sort()
    .map((name) => parse(JSON.parse(readFileSync(`${directory}/${name}`, "utf8"))));
}

export function exportCjk() {
  const characters = new Map<string, SeedCharacterEntry>();
  for (const document of readSeeds("data/characters", parseSeed)) {
    for (const character of document.characters) {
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
  return {
    schemaVersion: 1,
    sources: readFileSync("data/SOURCES.md", "utf8"),
    characters: [...characters.values()],
    words: readSeeds("data/words", parseWordSeed).flatMap((document) => document.words),
    sentences: readSeeds("data/sentences", parseSentenceSeed).flatMap((document) => document.sentences),
  };
}

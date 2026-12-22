import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TRACKS } from "../shared/types.ts";
import { exportCjk } from "./export-cjk.ts";

const deckNames = { kr: "Korean", jp: "Japanese", cn: "Mandarin" };

function clean(field: string) {
  return field.replace(/[\t\r\n]+/gu, " ").trim();
}

export function flashcardFiles(data: ReturnType<typeof exportCjk>) {
  const files = new Map<string, string>();
  const chinese: string[] = [];
  for (const track of TRACKS) {
    const rows = [
      "#separator:Tab", "#html:false", "#notetype:Basic",
      `#deck:Hanja Trainer::${deckNames[track]}`,
      "#columns:Front\tBack",
    ];
    for (const character of data.characters) {
      const entry = character.tracks.find((candidate) => candidate.track === track);
      if (!entry) continue;
      const reading = entry.track === "jp" ? [entry.on, entry.kun].filter(Boolean).join(" / ")
        : entry.track === "cn" ? entry.pinyin : entry.reading;
      if (!reading) continue;
      const meaning = clean(character.meaningEn || character.meaningKo);
      rows.push([`${entry.glyph} (${deckNames[track]})`, [reading, meaning].filter(Boolean).join(" — ")].map(clean).join("\t"));
      if (entry.track === "cn" && meaning) chinese.push([entry.glyph, clean(reading), meaning].join("\t"));
    }
    files.set(`cjk-v1-anki-${track}.txt`, rows.join("\n") + "\n");
  }
  files.set("cjk-v1-pleco.tsv", chinese.join("\n") + "\n");
  const licenses = data.licenses.map(({ source, license, url, applies_to }) => `- ${source} (${license}), ${applies_to}. ${url}`);
  files.set("CJK-SOURCES.md", [
    "# Flashcard data attribution",
    "",
    "Cards reformat the CJK v1 dataset for Anki and Pleco. The Japanese deck includes KANJIDIC2-derived fields under CC BY-SA 4.0.",
    "",
    ...licenses,
    "",
    data.sources,
  ].join("\n"));
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.argv[2] ?? "dist/flashcards";
  mkdirSync(directory, { recursive: true });
  for (const [name, contents] of flashcardFiles(exportCjk())) writeFileSync(join(directory, name), contents);
}

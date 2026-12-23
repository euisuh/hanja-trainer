#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { argv, env, stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { Buffer } from "node:buffer";
import { URL, pathToFileURL } from "node:url";

import { dictionaryServer, normalizeReading } from "../shared/dictionary-mcp.mjs";
export { dictionaryServer };

function readings(entry) {
  if (entry.track === "jp") return [entry.onMissing ? null : entry.on, entry.kunMissing ? null : entry.kun].flatMap((reading) => reading ? reading.split("・") : []);
  if (entry.track === "cn") return entry.pinyin.split(",");
  return [entry.reading, ...entry.reading.split(/[,/]/u).map((reading) => reading.trim().split(/\s+/u).at(-1))];
}

export function offlineDictionary(file) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (data.schemaVersion !== 1 || !Array.isArray(data.characters) || !Array.isArray(data.words)) {
    throw new Error("Expected a cjk-v1 dataset snapshot");
  }
  const characters = data.characters.sort((left, right) => Buffer.compare(Buffer.from(left.key), Buffer.from(right.key)));
  const response = (value) => globalThis.Response.json(value);
  return dictionaryServer(file, async (url) => {
    if (url.pathname === "/api/v1/search") {
      const reading = normalizeReading(url.searchParams.get("reading"));
      if (!reading || reading.includes("・")) return new globalThis.Response(null, { status: 400 });
      const after = url.searchParams.get("after") ?? "";
      const matches = characters.filter(({ key, tracks }) => Buffer.compare(Buffer.from(key), Buffer.from(after)) > 0
        && tracks.some((entry) => readings(entry).some((candidate) => normalizeReading(candidate) === reading)))
        .map(({ key, meaningEn }) => ({ key, meaningEn }));
      return response({ characters: matches.slice(0, 50), nextAfter: matches[50] ? matches[49].key : null });
    }
    if (url.pathname === "/api/v1/characters") {
      const track = url.searchParams.get("track");
      const level = url.searchParams.get("level").trim();
      const after = url.searchParams.get("after") ?? "";
      const matches = characters.flatMap(({ key, meaningEn, tracks }) => {
        if (Buffer.compare(Buffer.from(key), Buffer.from(after)) <= 0) return [];
        const entry = tracks.find((candidate) => candidate.track === track && (candidate.level ?? candidate.jlpt ?? candidate.hsk) === level);
        return entry ? [{ key, meaningEn, glyph: entry.glyph }] : [];
      });
      return response({ characters: matches.slice(0, 100), nextAfter: matches[100] ? matches[99].key : null });
    }
    const requested = decodeURIComponent(url.pathname.split("/")[4]).normalize("NFC");
    // Canonical key wins over a glyph match, as in resolveCharacterKey.
    const found = characters.find(({ key }) => key === requested)
      ?? characters.find(({ tracks }) => tracks.some(({ glyph }) => glyph === requested));
    if (!found) return new globalThis.Response(null, { status: 404 });
    const key = found.key;
    // Byte order matches SQLite's BINARY collation used by the live API.
    const bytes = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));
    const seen = new Set();
    const compounds = data.words.filter((word) => word.members.includes(key))
      .sort((left, right) => bytes(left.track, right.track) || left.levelOrd - right.levelOrd || bytes(left.glyph, right.glyph) || bytes(left.reading, right.reading))
      .filter(({ track, glyph, reading, level, sourceUrl }) => {
        const row = JSON.stringify([track, glyph, reading, level, sourceUrl]);
        return !seen.has(row) && seen.add(row);
      })
      .slice(0, 100).map(({ track, glyph, reading, level, sourceUrl }) => ({ track, glyph, reading, level, sourceUrl }));
    return response({ compounds });
  }, undefined, "cjk-v1.json");
}

if (argv[1] && import.meta.url === pathToFileURL(realpathSync(argv[1])).href) {
  const bundled = new URL("../cjk-v1.json", import.meta.url);
  const snapshot = env.HANJA_DATASET_PATH ? pathToFileURL(env.HANJA_DATASET_PATH) : bundled;
  const handle = env.HANJA_DATASET_PATH || (!env.HANJA_API_ORIGIN && existsSync(bundled))
    ? offlineDictionary(snapshot)
    : dictionaryServer(new URL(env.HANJA_API_ORIGIN ?? "https://hanja.uiseoya.com"));
  const lines = createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
      continue;
    }
    const response = await handle(message);
    if (response) stdout.write(JSON.stringify(response) + "\n");
  }
}

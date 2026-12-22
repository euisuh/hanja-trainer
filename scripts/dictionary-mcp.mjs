#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { argv, env, stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { URL, pathToFileURL } from "node:url";

import { dictionaryServer } from "../shared/dictionary-mcp.mjs";
export { dictionaryServer };

if (argv[1] && import.meta.url === pathToFileURL(realpathSync(argv[1])).href) {
  const origin = new URL(env.HANJA_API_ORIGIN ?? "https://hanja.uiseoya.com");
  const handle = dictionaryServer(origin);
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

import { readFileSync } from "node:fs";

const results = JSON.parse(readFileSync(0, "utf8") || "null");
if (!Array.isArray(results) || results.length !== 1 || results[0]?.success !== true
    || results[0]?.results?.length !== 1 || results[0].results[0]?.count !== 1) {
  throw new Error("Production deploy blocked. Set the administrator PIN through the Access-protected setup in docs/deploy.md.");
}

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { execPath } from "node:process";
import test from "node:test";

test("extracts one release and rejects a missing changelog entry", () => {
  const notes = execFileSync(execPath, ["scripts/release-notes.mjs", "0.1.0"], { encoding: "utf8" });
  assert.match(notes, /Initial release/u);
  assert.doesNotMatch(notes, /Guest practice profiles/u);
  const missing = spawnSync(execPath, ["scripts/release-notes.mjs", "0.0.0"], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing release notes for 0\.0\.0/u);
});

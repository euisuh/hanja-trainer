import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import process from "node:process";

test("production preflight requires exactly one configured administrator", () => {
  for (const [input, expected] of [
    [JSON.stringify([{ success: true, results: [{ count: 1 }] }]), 0],
    [JSON.stringify([{ success: true, results: [{ count: 0 }] }]), 1],
    [JSON.stringify([{ success: true, results: [{ count: 2 }] }]), 1],
    [JSON.stringify([{ success: false, results: [{ count: 1 }] }]), 1],
    ["", 1],
  ]) {
    const result = spawnSync(process.execPath, ["scripts/assert-production-pin.mjs"], { input });
    assert.equal(result.status, expected, result.stderr.toString());
  }
});

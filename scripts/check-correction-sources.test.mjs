import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

const script = path.resolve("scripts/check-correction-sources.mjs");

function run({ extra = "data/characters/x.json", body = "", labels = [] }) {
  const dir = mkdtempSync(path.join(tmpdir(), "corr-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(path.join(dir, "README"), "x");
  git("add", ".");
  git("commit", "-qm", "base");
  const sha = git("rev-parse", "HEAD");
  mkdirSync(path.join(dir, path.dirname(extra)), { recursive: true });
  writeFileSync(path.join(dir, extra), "{}");
  if (extra !== "data/characters/x.json") {
    mkdirSync(path.join(dir, "data/characters"), { recursive: true });
    writeFileSync(path.join(dir, "data/characters/x.json"), "{}");
  }
  git("add", ".");
  git("commit", "-qm", "change");
  const eventPath = path.join(dir, "event.json");
  writeFileSync(eventPath, JSON.stringify({ pull_request: { base: { sha }, body, labels: labels.map((name) => ({ name })) } }));
  try {
    execFileSync("node", [script], { cwd: dir, env: { ...process.env, GITHUB_EVENT_PATH: eventPath }, stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

test("seed change without Source line fails", () => assert.equal(run({}), false));
test("Source URL passes, including trailing text", () => {
  assert.equal(run({ body: "Source: https://example.com/x" }), true);
  assert.equal(run({ body: "Source: https://example.com/x (KANJIDIC2)" }), true);
});
test("generator in the diff does not exempt the check", () => assert.equal(run({ extra: "scripts/generate-jp-jlpt.mjs" }), false));
test("generated-data label exempts the check", () => assert.equal(run({ labels: ["generated-data"] }), true));

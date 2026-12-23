import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
const base = event.pull_request.base.sha;
const changed = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`, "--", "data/characters", "scripts"], { encoding: "utf8" }).split("\n");
const seedChanged = changed.some((file) => file.startsWith("data/characters/") && file.endsWith(".json"));
// Regenerated data cites its source inside the generator, so it is exempt.
const generated = changed.some((file) => /^scripts\/generate-[^/]+\.mjs$/u.test(file))
  || (event.pull_request.labels ?? []).some((label) => label.name === "generated-data");
if (seedChanged && !generated && !/^Source:\s+https:\/\/[^\s<>]+/imu.test(event.pull_request.body ?? "")) {
  throw new Error("Character seed changes require a Source: https://… line in the pull request description.");
}

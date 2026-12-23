import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
const base = event.pull_request.base.sha;
const changed = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`, "--", "data/characters"], { encoding: "utf8" });
if (changed.split("\n").some((file) => file.endsWith(".json"))
    && !/^Source:\s+https:\/\/[^\s<>]+[ \t]*$/imu.test(event.pull_request.body ?? "")) {
  throw new Error("Character seed changes require a Source: https://… line in the pull request description.");
}

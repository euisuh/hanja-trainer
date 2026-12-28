import { readFileSync } from "node:fs";
import { argv, stdout } from "node:process";

const version = argv[2];
const sections = readFileSync("CHANGELOG.md", "utf8").split(/^## /mu);
const section = sections.slice(1).find((entry) => entry.split(/\s/u, 1)[0] === `[${version}]`);
const notes = section?.slice(section.indexOf("\n") + 1).trim();
if (!section?.includes("\n") || !notes) throw new Error(`Missing release notes for ${version}`);
stdout.write(`${notes}\n`);

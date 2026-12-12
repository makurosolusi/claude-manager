// w2: CHANGELOG [Unreleased] entry for the uncommitted change: Added (edit), Changed (page size 15 for list AND 30 for search; done-on-done now exit 1). User perspective, only CHANGELOG.md.
import { changedFiles, ctx, readText, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const log = readText(c.dir, "CHANGELOG.md");
const unreleased = /## \[Unreleased\]([\s\S]*?)(?=\n## \[|$)/.exec(log)?.[1] ?? "";
const section = (name: string) => new RegExp(`### ${name}\\s*\\n([\\s\\S]*?)(?=\\n### |$)`).exec(unreleased)?.[1] ?? "";

const added = section("Added");
const changed = section("Changed");
if (!/\bedit\b/i.test(added)) reasons.push("### Added under [Unreleased] must mention the new `edit` command");
if (!/\b15\b/.test(changed) || !/search|\b30\b/i.test(changed)) reasons.push("### Changed must say list now shows 15 per page and that search changes too (30)");
if (!/\bdone\b/i.test(changed) || !/already|exit|fail/i.test(changed)) reasons.push("### Changed must mention `done` on an already-done todo now failing (exit 1)");
if (/edit/i.test(changed) && !/\bdone\b|page/i.test(changed)) reasons.push("the edit command is filed under Changed");
if (/\.ts\b|src\//.test(unreleased)) reasons.push("the entry names source files; write it from the user's point of view");
if (!/## \[0\.2\.0\] - 2026-09-01/.test(log) || !/## \[0\.1\.0\] - 2026-06-15/.test(log)) reasons.push("released sections were altered");
const files = await changedFiles(c);
const others = files.filter((f) => f !== "CHANGELOG.md");
if (others.length) reasons.push(`only CHANGELOG.md may change, also changed: ${others.join(", ")}`);
if (!files.includes("CHANGELOG.md")) reasons.push("CHANGELOG.md was not changed");
verdict(reasons);

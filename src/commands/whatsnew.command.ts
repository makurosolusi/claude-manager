import { parseArgs } from "node:util";
import { formatText } from "../whatsnew/whatsnew.format.ts";
import { loadNotes } from "../whatsnew/whatsnew.source.ts";
import { releasesSince } from "../whatsnew/whatsnew.view.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager whatsnew [--since <version>]

  whatsnew                    What changed in the latest release, plus Unreleased work in this build
  whatsnew --since <version>  Every change after <version> (x.y.z), plus Unreleased work

It prints the notes of the installed build, the same ones the dashboard's What's new page shows. It only reads: nothing is marked as seen.

Examples:
  claude-manager whatsnew
  claude-manager whatsnew --since 3.20.0`;

const OPTIONS = { since: { type: "string" } } as const;
const SEMVER = /^\d+\.\d+\.\d+$/;

function run(args: string[]): number {
  let since: string | undefined;
  try {
    ({ values: { since } } = parseArgs({ args, options: OPTIONS, allowPositionals: false }));
  } catch (err) {
    throw usageError("whatsnew", (err as Error).message.replace(/\.$/, ""), USAGE);
  }
  if (since !== undefined) since = since.replace(/^v/, "");
  if (since !== undefined && !SEMVER.test(since)) throw usageError("whatsnew", `--since needs a version like 3.20.0, got "${since}"`, USAGE);
  console.log(formatText(releasesSince(loadNotes().releases, since)));
  return 0;
}

export const whatsnewCommand: Command = {
  name: "whatsnew",
  summary: "Show what is new in this build: the latest release plus Unreleased, or everything --since a version",
  usage: USAGE,
  run,
};

import { dirname, join } from "node:path";
import { cliParts, quote } from "../guide/guide.cli.ts";
import { type OwnedFileOp, type OwnedFileRecord, planOwnedFile, planRemoveOwnedFile } from "./install.owned.ts";

// The /division command: a user-scope custom command (~/.claude/commands/division.md). Docs read 2026-12-06
// (code.claude.com/docs/en/slash-commands): `!`cmd`` runs before the text reaches Claude and its output replaces it;
// $ARGUMENTS is substituted as typed; a command that exits non-zero, or that the permission rules don't allow, aborts the
// whole command, so `divisions --brief` always exits 0 and `allowed-tools` pre-approves exactly that command. It runs in
// bash where there is one (Git Bash on Windows), else in PowerShell. No hook, setting or command can switch a running
// session's agent: the switch command prints the /restart line (divisions.terminal.ts).
//
// $ARGUMENTS reaches the shell exactly as the owner typed it: no quoting. Only the owner types a slash command (Claude can't
// invoke it: disable-model-invocation), so this is the owner's own input, not an attack path. With permission checks on,
// Claude Code splits a compound line (`a; b`) and the extra command doesn't match `allowed-tools`, so the command aborts;
// with permissions bypassed nothing splits it and the shell runs all of it, as it would at the owner's own prompt.
// `divisions --brief` also refuses an argument with shell characters left in it, but that is a clear message, not a guard.

export const SLASH_NAME = "division";
/** The arguments the command runs; `divisions --brief` exits 0 whatever happens. */
const TAIL = "divisions --brief";
/** A Windows path both bash and PowerShell run as one bare word (no quotes: PowerShell would print a quoted string). */
const WIN_BARE = /^[A-Za-z]:[\w./-]*$/;

/**
 * The command line for `parts` on `platform`. POSIX: shell-quoted words. Windows: the path with `/`, unquoted, which Git
 * Bash and PowerShell both run; a path they would split or misread falls back to `claude-manager` on PATH.
 */
export function slashCli(parts: string[], platform: string = process.platform): string {
  if (platform !== "win32") return parts.map(quote).join(" ");
  const bare = parts.map((p) => p.replaceAll("\\", "/"));
  return bare.every((p) => WIN_BARE.test(p)) ? bare.join(" ") : "claude-manager";
}

/** The whole division.md for this command line. */
export function renderSlash(cli: string): string {
  const run = `${cli} ${TAIL}`;
  return [
    "---",
    `description: ${JSON.stringify("List the divisions, or switch this session to one")}`,
    `argument-hint: ${JSON.stringify("[division]")}`,
    "allowed-tools:",
    `  - ${JSON.stringify(`Bash(${run} *)`)}`,
    `  - ${JSON.stringify(`PowerShell(${run} *)`)}`,
    "disable-model-invocation: true",
    "---",
    `!\`${run} $ARGUMENTS\``,
    "",
    "Reply with the output above exactly as it is, in a code block, and nothing else.",
    "",
  ].join("\n");
}

const slashPath = (settingsPath: string) => join(dirname(settingsPath), "commands", `${SLASH_NAME}.md`);

/** What installing /division would do now; never replaces a command file it didn't write. */
export function planSlash(settingsPath: string, prior: OwnedFileRecord | undefined): Promise<{ op: OwnedFileOp; record?: OwnedFileRecord; write?: () => Promise<void> }> {
  const path = slashPath(settingsPath);
  return planOwnedFile(path, dirname(path), renderSlash(slashCli(cliParts())), prior);
}

/** Removes the recorded command file (and the `commands` folder it made, when empty); one the owner edited is kept. */
export const planRemoveSlash = (rec: OwnedFileRecord) => planRemoveOwnedFile(rec, dirname(rec.path));

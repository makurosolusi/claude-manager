import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Every chat Claude starts in has the app's window and cache lifetime (`withChatWindow`). This lists every place in src
// that can start Claude, so a new one fails here until it is sent through `connEnv`, or shown to be no chat.

const SRC = join(import.meta.dir, "../src");
const STARTS = /\b(?:claudeArgv|claudeCmd|resolveClaudeBin|claudeBin)\(|\b(?:ChatProcess|PtyProcess)\.spawn\b|\bspawn(?:Sync)?\(\s*\[\s*["']claude["']/g;

/** Chats: each must hold the text that sends its child env through `withChatWindow`. */
const CHATS: Record<string, string> = {
  "host/manager.spawn.ts": "(o.connEnv ?? ",
  "host/manager.lifecycle.ts": "connEnv: (e) => this.connEnv(rec, e)",
  "host/manager.terminal.ts": "this.connEnv(rec, ",
};

/** No chat: one call, a version or account check, a path lookup, or the owner's own shell. */
const NOT_CHATS = [
  "brain/brain.checkpoint.ts", "brain/brain.consolidate.ts", "claude/claude.auth.login.ts", "claude/claude.auth.ts", "claude/claude.bin.ts",
  "claude/connection.check.ts", "claude/plugins.cli.ts", "commands/doctor.claude.host.ts", "commands/doctor.command.ts", "eval/eval.run.ts",
  "host/chat.lines.ts", "host/claude.update.ts", "host/claude.version.host.ts", "host/host.voice.ts", "host/manager.continue.ts",
  "host/job.light.ts", // one scheduled question, answered by one `oneshot` call
  "jobs/job.read.ts", // reads one sentence as a schedule, by one `oneshot` call
  "notes/notes.rec.summary.ts", "peers/peers.desk.ts", "policy/policy.hook.ts", "server/claude.bin.api.ts", "server/side.question.api.ts",
  "policy/preset.facts.ts", // only asks Claude's version
  "server/desktop.job.ts", // only looks up the claude binary for quick.session.ts
  "server/desktop.second.ts", // only looks up the claude binary for quick.session.ts
  "server/quick.api.ts", // only looks up the claude binary for quick.session.ts
  "server/quick.session.ts", // answers spoken words: `claude -p` with no tools, MCP, settings or saved session
  "server/since.summary.ts", "server/workspace.shells.ts", "setup/setup.state.ts",
];

/** A file without its comment lines. */
const read = (file: string) => readFileSync(join(SRC, file), "utf8").replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
const found = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(SRC)]
  .map((f) => f.replaceAll("\\", "/"))
  .filter((f) => !f.startsWith("web/") && read(f).match(STARTS))
  .sort();

test("every place that can start Claude is a known chat or known not to be one", () => {
  expect(found).toEqual([...Object.keys(CHATS), ...NOT_CHATS].sort());
});

test("every chat start sends its env through the window", () => {
  for (const [file, text] of Object.entries(CHATS)) expect(read(file)).toContain(text);
  expect(read("host/manager.connection.ts")).toContain("return withChatWindow(env, this.pickedEnv(rec, env)");
});

test("chat processes are spawned in two places only", () => {
  const spawns = found.flatMap((f) => (read(f).match(/\b(?:ChatProcess|PtyProcess)\.spawn\b/g) ?? []).map(() => f));
  // quick.session.ts is no chat: the short-lived, isolated process for spoken words (see NOT_CHATS).
  expect(spawns).toEqual(["host/manager.lifecycle.ts", "host/manager.terminal.ts", "server/quick.session.ts", "server/workspace.shells.ts"]);
});

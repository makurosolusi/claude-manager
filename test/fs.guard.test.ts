import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

// The host must never block on a path it does not control (docs/decisions/2026-12-16-host-fs-never-blocks.md). In
// src/server and src/host a blocking realpath/open/stat/readdir/exists on a variable path is allowed only in the files below, each with
// the exact number of calls and why they only touch the claude-manager home or a project root it already resolved.
// Anything else goes through src/host/fs.safe.ts. A new call in a listed file fails too: look at it, then raise the count.

const ROOT = join(import.meta.dir, "..");
const CALL = /\b(realpathSync\.native|realpathSync|openSync|statSync|readdirSync|existsSync|realPath|realPathOr)\(\s*/g;

/** File to [calls, reason]. "Later" entries touch foreign paths and are the next fs.safe steps, not exceptions. */
const ALLOWED: Record<string, [number, string]> = {
  "src/host/fs.safe.helper.ts": [3, "the helper itself: runs in the fs.safe child process, never on the host thread"],
  "src/host/apps.alert.ts": [1, "lists the held-worker markers in the host dir of the claude-manager home"],
  "src/host/approvals.audit.ts": [1, "appends the approvals audit log in the claude-manager home"],
  "src/host/chat.attachments.ts": [2, "staged uploads in the claude-manager home"],
  "src/host/chat.images.ts": [2, "image blobs and their notes in the claude-manager home"],
  "src/host/chat.stdio.ts": [5, "a chat's own FIFO (opened O_RDWR, never waits for a writer) and logs in the host dir"],
  "src/host/host.condense.store.ts": [1, "whether condense.json is there, in the host dir of the claude-manager home"],
  "src/host/host.condenser.ts": [1, "the age of a chat's carry-over file, in the brain folder of the claude-manager home"],
  "src/host/host.brain.inject.ts": [2,"the vault copy in the claude-manager home; later: the Claude transcript"],
  "src/host/host.ensure.ts": [3, "the host log and the stopped marker in the claude-manager home"],
  "src/host/host.owned.ts": [1, "the owned-sessions file in the claude-manager home"],
  "src/host/host.restart.files.ts": [2, "the restarting marker in the claude-manager home"],
  "src/host/host.restart.ts": [3, "the new host's logs and the chat folder in the claude-manager home"],
  "src/host/host.sample.ts": [1, "the stack-sample folder in the claude-manager home"],
  "src/host/host.state.ts": [3, "the host log (size and tail) and whether state.json is there, in the claude-manager home"],
  "src/host/manager.name.avoid.ts": [1, "whether the peers database is there, in the claude-manager home"],
  "src/host/manager.reattach.ts": [3, "chat folders and handoff files in the claude-manager home"],
  "src/host/shadow.git.ts": [1, "the shadow repo in the claude-manager home"],
  "src/host/shadow.ledger.ts": [1, "the changes ledger in the claude-manager home"],
  "src/host/shells.expect.ts": [1, "the shell history file in the claude-manager home"],
  "src/host/workers.ledger.ts": [3, "the workers ledger in the claude-manager home; later: a worker's Claude transcript"],
  "src/host/vault.files.ts": [7, "vault copies in the claude-manager home; later: the transcript folder it copies from"],
  "src/host/vault.ts": [19, "vault copies in the claude-manager home; later: the transcript it copies from"],
  "src/host/chat.lines.ts": [1, "later: whether a manager's cwd still exists, on a failed spawn"],
  "src/host/health.context.ts": [1, "later: whether a manager's Claude transcript exists"],
  "src/host/manager.continue.ts": [2, "later: reads a Claude transcript (transcript readers step)"],
  "src/host/pins.ts": [1, "later: walks up from a manager's cwd looking for .git"],
  "src/host/host.sleep.ts": [1, "later: realpath of a sleeping project's folder"],
  "src/host/shells.progress.ts": [3, "later: the CLI's task output files under the temp folders"],
  "src/server/brain.keys.ts": [1, "the brain folder in the claude-manager home"],
  "src/server/browser.steps.ts": [1, "a session's ledger file in the claude-manager browser history folder (the id is checked by HISTORY_ID_RE)"],
  "src/server/dashboard.registry.ts": [1, "the dashboards folder in the claude-manager home"],
  "src/server/desktop.deps.ts": [2, "the stopped marker in the claude-manager home, and the version file beside the Desktop helper in the program's own files"],
  "src/server/keys.child.ts": [3, "the key listener's own folder and config.json, both in the claude-manager home"],
  "src/server/devices.store.ts": [1, "the paired-devices file in the claude-manager home"],
  "src/server/at.once.records.ts": [1, "whether tasks.db is there, in the claude-manager home"],
  "src/server/quick.facts.ts": [1, "whether tasks.db is there, in the claude-manager home"],
  "src/server/nodes.read.api.ts": [1, "the nodes database in the claude-manager home"],
  "src/server/project.env.ts": [1, "the temp folder, read once per request"],
  "src/server/workspace.upload.ts": [1, "a staged upload in the claude-manager home"],
  "src/server/video.stats.ts": [1, "the size of the lag-numbers file in the claude-manager home"],
  "src/server/policy.api.ts": [1, "the fixed managed-settings files of Claude Code"],
  "src/server/workspace.path.ts": [2, "known project roots and the fixed system roots; later: resolveRoot through fs.safe"],
  "src/server/workspace.atomic.ts": [3, "a file inside a project root already resolved by resolveRoot/confine"],
  "src/server/workspace.detect.ts": [2, "lock and entry files in a resolved project root"],
  "src/server/files.download.ts": [8, "the folder zip walks a folder inside a project root already resolved by resolveRoot/confine"],
  "src/server/files.info.ts": [2, "chmod opens one file inside a resolved project root (O_NOFOLLOW|O_NONBLOCK, never waits on a FIFO)"],
  "src/server/workspace.files.ts": [9,"files and folders inside a project root already resolved by resolveRoot/confine"],
  "src/server/workspace.files.copy.ts": [3, "copy/duplicate inside a project root resolved by confine; links skipped, never followed"],
  "src/server/workspace.git.ts": [1, "the .git folder of a resolved project root"],
  "src/server/workspace.preview.ts": [1, "a file inside a resolved project root"],
  "src/server/workspace.shells.hints.ts": [1, "a file inside a resolved project root (confine)"],
  "src/server/workspace.worktree.ts": [2, "compares worktree folders of a resolved project root"],
  "src/server/attachments.api.ts": [1, "later: reads a line of a Claude transcript (transcript readers step)"],
  "src/server/managers.api.ts": [1, "later: whether each manager's cwd still exists, per list request"],
  "src/server/workspace.chats.trash.ts": [14, "later: Claude transcripts of a project (transcript readers step)"],
};

/** True when the first argument starting at `at` is a plain string: quoted, or a template literal without `${`. */
function literalAt(code: string, at: number): boolean {
  const q = code[at];
  if (q === "'" || q === "\"") return true;
  if (q !== "`") return false;
  const end = code.indexOf("`", at + 1);
  return end > 0 && !code.slice(at + 1, end).includes("${");
}

/** Names of the guarded calls in `code` whose first argument is not a plain string (comment lines skipped, calls may span lines). */
function guardedCalls(code: string): string[] {
  const text = code.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  return [...text.matchAll(CALL)].filter((m) => !literalAt(text, m.index! + m[0].length)).map((m) => m[1]!);
}

async function blockingCalls(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const dir of ["src/server", "src/host"]) {
    for await (const rel of new Glob(`${dir}/**/*.ts`).scan({ cwd: ROOT })) {
      const n = guardedCalls(await Bun.file(join(ROOT, rel)).text()).length;
      if (n) out.set(rel, n);
    }
  }
  return out;
}

test("no blocking realpath/open/stat on variable paths in src/server and src/host outside fs.safe and the allowlist", async () => {
  const found = await blockingCalls();
  const problems: string[] = [];
  for (const [file, n] of found) {
    const allowed = ALLOWED[file]?.[0];
    if (allowed === undefined) problems.push(`${file}: ${n} blocking call(s); use src/host/fs.safe.ts`);
    else if (n !== allowed) problems.push(`${file}: ${n} blocking call(s), allowlist says ${allowed}; check them and update ALLOWED`);
  }
  for (const file of Object.keys(ALLOWED)) if (!found.has(file)) problems.push(`${file}: no blocking calls left; drop it from ALLOWED`);
  expect(problems).toEqual([]);
});

test("the guard sees variable-path calls and skips plain strings, other names and comments", () => {
  const sample = [
    "const a = statSync(path); const b = realPath(\"/tmp\"); const c = fstatSync(fd); const d = lstatSync(p);",
    "realpathSync.native(dir); readdirSync(dir, { withFileTypes: true }); existsSync('/etc/hosts');",
    "openSync(`/tmp/x`); openSync(`${dir}/x`, \"r\");",
    "const e = existsSync(",
    "  join(home, \".git\"),",
    ");",
    "// statSync(commented)",
    " * readdirSync(in a doc comment)",
  ].join("\n");
  expect(guardedCalls(sample)).toEqual(["statSync", "realpathSync.native", "readdirSync", "openSync", "existsSync"]);
});

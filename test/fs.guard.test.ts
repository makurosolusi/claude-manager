import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

// The host must never block on a path it does not control (docs/decisions/2026-12-16-host-fs-never-blocks.md). In
// src/server and src/host a blocking realpath/open/stat on a variable path is allowed only in the files below, each with
// the exact number of calls and why they only touch the claude-manager home or a project root it already resolved.
// Anything else goes through src/host/fs.safe.ts. A new call in a listed file fails too: look at it, then raise the count.

const ROOT = join(import.meta.dir, "..");
const CALL = /\b(realpathSync|openSync|statSync|realPath|realPathOr)\(\s*(.)/g;
const LITERAL = /["'`]/;

/** File to [calls, reason]. "Later" entries touch foreign paths and are the next fs.safe steps, not exceptions. */
const ALLOWED: Record<string, [number, string]> = {
  "src/host/fs.safe.helper.ts": [2, "the helper itself: runs in the fs.safe child process, never on the host thread"],
  "src/host/approvals.audit.ts": [1, "appends the approvals audit log in the claude-manager home"],
  "src/host/chat.attachments.ts": [1, "staged uploads in the claude-manager home"],
  "src/host/chat.stdio.ts": [5, "a chat's own FIFO (opened O_RDWR, never waits for a writer) and logs in the host dir"],
  "src/host/host.ensure.ts": [1, "the host log in the claude-manager home"],
  "src/host/host.owned.ts": [1, "the owned-sessions file in the claude-manager home"],
  "src/host/host.restart.files.ts": [1, "the restarting marker in the claude-manager home"],
  "src/host/host.restart.ts": [2, "the new host's stdout/stderr logs in the claude-manager home"],
  "src/host/host.state.ts": [2, "the host log in the claude-manager home"],
  "src/host/workers.ledger.ts": [1, "the workers ledger in the claude-manager home"],
  "src/host/vault.files.ts": [6, "vault copies in the claude-manager home; later: the transcript it copies from"],
  "src/host/vault.ts": [6, "vault copies in the claude-manager home; later: the transcript it copies from"],
  "src/host/manager.continue.ts": [2, "later: reads a Claude transcript (transcript readers step)"],
  "src/host/host.sleep.ts": [1, "later: realpath of a sleeping project's folder"],
  "src/host/shells.progress.ts": [3, "later: the CLI's task output files under the temp folders"],
  "src/server/devices.store.ts": [1, "the paired-devices file in the claude-manager home"],
  "src/server/project.env.ts": [1, "the temp folder, read once per request"],
  "src/server/workspace.path.ts": [2, "known project roots and the fixed system roots; later: resolveRoot through fs.safe"],
  "src/server/workspace.atomic.ts": [3, "a file inside a project root already resolved by resolveRoot/confine"],
  "src/server/workspace.files.ts": [6, "files inside a project root already resolved by resolveRoot/confine"],
  "src/server/workspace.git.ts": [1, "the .git folder of a resolved project root"],
  "src/server/workspace.preview.ts": [1, "a file inside a resolved project root"],
  "src/server/workspace.shells.hints.ts": [1, "a file inside a resolved project root (confine)"],
  "src/server/workspace.worktree.ts": [2, "compares worktree folders of a resolved project root"],
  "src/server/attachments.api.ts": [1, "later: reads a line of a Claude transcript (transcript readers step)"],
  "src/server/workspace.chats.trash.ts": [4, "later: Claude transcripts of a project (transcript readers step)"],
};

/** Calls with a non-literal first argument, per file, comment lines skipped. */
async function blockingCalls(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const dir of ["src/server", "src/host"]) {
    for await (const rel of new Glob(`${dir}/**/*.ts`).scan({ cwd: ROOT })) {
      const text = await Bun.file(join(ROOT, rel)).text();
      let n = 0;
      for (const line of text.split("\n")) {
        if (/^\s*(\/\/|\*)/.test(line)) continue;
        for (const m of line.matchAll(CALL)) if (!LITERAL.test(m[2]!)) n++;
      }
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

test("the guard sees a call", () => {
  const sample = "const a = statSync(path); const b = realPath(\"/tmp\"); const c = fstatSync(fd);";
  expect([...sample.matchAll(CALL)].filter((m) => !LITERAL.test(m[2]!)).map((m) => m[1])).toEqual(["statSync"]);
});

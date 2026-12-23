import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveClaudeBin } from "../src/claude/claude.bin.ts";
import { HostClaudeVersion } from "../src/host/claude.version.host.ts";
import { claudeHealth } from "../src/host/health.claude.ts";
import type { HealthContext } from "../src/host/health.ts";
import type { HostFacts } from "../src/host/health.context.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// Several Claude Code versions: the app runs the newest that starts, says so with Undo, and leaves PATH alone.

const { test: unix } = posixOnly("shell-script stand-ins for claude");
const home = useTempHome();
const PATH = process.env.PATH;
afterEach(() => void (process.env.PATH = PATH));

const install = (dir: string, version: string | null): string => {
  mkdirSync(join(home.home, dir), { recursive: true });
  const bin = join(home.home, dir, "claude");
  writeFileSync(bin, version ? `#!/bin/sh\necho "${version} (Claude Code)"\n` : "#!/bin/sh\nexit 1\n");
  chmodSync(bin, 0o755);
  return bin;
};
let old: string;
beforeEach(() => {
  old = install("onpath", "2.1.300");
  process.env.PATH = `${join(home.home, "onpath")}:/usr/bin:/bin`;
});

const host = (others: string[]) => {
  const facts: HostFacts = { claudeVersion: null, crashMaxResumes: 3 };
  const v = new HostClaudeVersion({ facts, claudeBin: ["claude"], installs: () => [old, ...others], onChange: () => {}, log: () => {} });
  const warnings = () => claudeHealth({ mode: "chat", pid: null } as ManagerRecord, { claudeVersion: facts.claudeVersion, claude: { path: facts.claudePath ?? null, checkedAt: null, readError: null, installs: facts.claudeInstalls ?? [], newest: facts.claudeNewest ?? null } } as HealthContext);
  return { v, facts, warnings };
};

unix("the newest version that starts is run and said in one line; Undo goes back to PATH for good", async () => {
  const newer = install("newer", "2.1.340");
  const broken = install("broken", null);
  const h = host([newer, broken]);

  await h.v.refresh();
  expect(resolveClaudeBin(true).path).toBe(newer);
  expect([h.facts.claudePath, h.facts.claudeVersion]).toEqual([newer, "2.1.340"]);
  expect(h.warnings().map((w) => [w.code, w.severity, w.primaryAction.verb])).toEqual([["claude-newest", "info", "claude.newest.undo"]]);
  expect(process.env.PATH).not.toContain("newer");

  await h.v.undoNewest();
  await h.v.refresh();
  expect(resolveClaudeBin(true).path).toBe(old);
  expect(h.facts.claudeVersion).toBe("2.1.300");
  expect(h.warnings().filter((w) => w.code === "claude-newest" || w.code === "claude-shadowed")).toEqual([]);
});

unix("a picked version that is gone gives way to PATH by itself", async () => {
  const newer = install("newer", "2.1.340");
  const h = host([newer]);
  await h.v.refresh();
  rmSync(newer);
  expect(resolveClaudeBin(true).path).toBe(old);
});

test("with one version there is nothing to pick or say", async () => {
  if (process.platform === "win32") return;
  const h = host([]);
  await h.v.refresh();
  expect(h.facts.claudeNewest).toBeNull();
});

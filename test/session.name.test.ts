import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleLifecycle, startTitle } from "../src/commands/hook.lifecycle.ts";
import { titleText } from "../src/control/message.mark.ts";
import { chatArgv } from "../src/host/chat.argv.ts";
import { childLaunch } from "../src/host/manager.spawn.ts";
import { ptyArgv } from "../src/host/pty.argv.ts";
import {
  checkSessionName, isGeneratedSessionName, projectLabel, recordSessionName, SESSION_NAME_ENV, SESSION_NAME_MAX, sessionName, validSessionName,
} from "../src/host/session.name.ts";
import { parseEntry } from "../src/ingest/ingest.parser.ts";
import { outsideSessions } from "../src/managers/outside.sessions.ts";
import { deriveTitle } from "../src/server/session.title.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic ids, paths and transcript lines; no real claude runs here.
useTempHome();
const SID = "11111111-2222-4333-8444-555555555555";
const FORK = "22222222-3333-4444-8555-666666666666";
const CLI_MARK = "[claude-manager] Message sent with the command line by cli:";
const valueOf = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

describe("sessionName", () => {
  test("role and project, plus the topic when known", () => {
    expect(sessionName({ role: "manager", project: "claude-manager" })).toBe("manager claude-manager");
    expect(sessionName({ role: "manager", project: "claude-manager", topic: "Remotes redesign" })).toBe("manager claude-manager: Remotes redesign");
  });

  test("clamps to SESSION_NAME_MAX with an ellipsis, keeping the fork suffix", () => {
    const long = sessionName({ role: "manager", project: "claude-manager", topic: "x".repeat(100) });
    expect(Array.from(long)).toHaveLength(SESSION_NAME_MAX);
    expect(long.endsWith("…")).toBe(true);
    const fork = sessionName({ role: "manager", project: "claude-manager", topic: "x".repeat(100), fork: true });
    expect(Array.from(fork)).toHaveLength(SESSION_NAME_MAX);
    expect(fork.endsWith("… (fork)")).toBe(true);
    expect(sessionName({ role: "claude", project: "app", fork: true })).toBe("claude app (fork)");
  });

  test("drops control characters and newlines; the topic is its first line", () => {
    expect(sessionName({ role: "manager", project: "a\u0007pp", topic: "first\tline\nsecond line" })).toBe("manager a pp: first line");
  });

  test("strips a command's mark from the topic", () => {
    expect(sessionName({ role: "manager", project: "app", topic: `${CLI_MARK}\nFix the login` })).toBe("manager app: Fix the login");
  });

  test("never starts with a dash", () => {
    expect(sessionName({ role: "--evil", project: "app" })).toBe("evil app");
  });

  test("a Claude Code worktree is the repo plus the worktree name", () => {
    expect(projectLabel("/work/acme/.claude/worktrees/feat-login")).toBe("acme feat-login");
    expect(projectLabel("/work/acme/")).toBe("acme");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "cm-sn-")));
    const wt = join(root, "acme", ".claude", "worktrees", "fix-x");
    mkdirSync(join(wt, ".git"), { recursive: true });
    expect(recordSessionName({ agent: "backend-manager", cwd: join(wt), name: "API" })).toBe("backend-manager acme fix-x: API");
  });

  test("validSessionName and checkSessionName", () => {
    expect(validSessionName("manager app")).toBe(true);
    for (const bad of ["", " ", "-x", "--name", "a\nb", "a\u0000b", "x".repeat(SESSION_NAME_MAX + 1)]) {
      expect([bad, validSessionName(bad)]).toEqual([bad, false]);
      expect(() => checkSessionName(bad)).toThrow(/invalid session name/);
    }
  });
});

describe("--name argv", () => {
  test("chatArgv and ptyArgv put the name in its own entry and reject a leading dash", () => {
    expect(valueOf(chatArgv({ id: SID, mode: "new", name: "manager app" }), "--name")).toBe("manager app");
    expect(valueOf(chatArgv({ id: SID, mode: "fork", forkId: FORK, name: "manager app (fork)" }), "--name")).toBe("manager app (fork)");
    expect(chatArgv({ id: SID, mode: "resume" })).not.toContain("--name");
    expect(valueOf(ptyArgv({ id: SID, mode: "new", agent: "manager", name: "manager app" }), "--name")).toBe("manager app");
    expect(() => chatArgv({ id: SID, mode: "new", name: "-p" })).toThrow(/invalid session name/);
    expect(() => ptyArgv({ id: SID, mode: "new", agent: "manager", name: "--resume" })).toThrow(/invalid session name/);
  });

  const launch = (mode: "new" | "resume" | { fork: string }, name: string) =>
    childLaunch({ claudeBin: ["claude"], id: FORK, agent: "manager", mode, mcpConfig: "/m.json", env: {}, name });

  test("childLaunch: --name on new and fork, none on resume; the env names every child for the hook", () => {
    const fresh = launch("new", "manager app");
    expect(valueOf(fresh.cmd, "--name")).toBe("manager app");
    expect(fresh.env[SESSION_NAME_ENV]).toBe("manager app");
    const resumed = launch("resume", "manager app");
    expect(resumed.cmd).not.toContain("--name");
    expect(resumed.env[SESSION_NAME_ENV]).toBe("manager app");
    const fork = launch({ fork: SID }, "manager app (fork)");
    expect(valueOf(fork.cmd, "--name")).toBe("manager app (fork)");
    expect(valueOf(fork.cmd, "--session-id")).toBe(FORK);
  });
});

describe("SessionStart sessionTitle", () => {
  const env = { [SESSION_NAME_ENV]: "manager app" };
  test("names a session that has no title yet", () => {
    expect(startTitle({ session_title: "" }, env)).toBe("manager app");
    expect(startTitle({}, env)).toBe("manager app");
  });

  test("never overwrites a title (the owner's /rename), and ignores a missing or invalid env name", () => {
    expect(startTitle({ session_title: "my own name" }, env)).toBeNull();
    expect(startTitle({}, {})).toBeNull();
    expect(startTitle({}, { [SESSION_NAME_ENV]: "-bad" })).toBeNull();
  });

  test("the hook output carries sessionTitle next to the context", () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "cm-sn-proj-")));
    const out = JSON.parse(handleLifecycle("session-start", { session_id: SID, cwd, source: "resume" }, env, {}));
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.sessionTitle).toBe("manager app");
    const renamed = handleLifecycle("session-start", { session_id: SID, cwd, source: "resume", session_title: "mine" }, env, {});
    expect(renamed ? JSON.parse(renamed).hookSpecificOutput.sessionTitle : undefined).toBeUndefined();
  });
});

describe("dashboard titles", () => {
  const ctx = { agentId: null, storePromptText: true };
  test("the transcript reader takes the owner's custom-title, not a generated one", () => {
    expect(parseEntry({ type: "custom-title", customTitle: "Billing rewrite", sessionId: SID }, ctx)).toEqual({ session: { id: SID, title: "Billing rewrite" } });
    expect(parseEntry({ type: "custom-title", customTitle: "manager claude-manager: Remotes", sessionId: SID }, ctx)).toEqual({});
    expect(isGeneratedSessionName("backend-manager acme (fork)")).toBe(true);
    expect(isGeneratedSessionName("Fix login")).toBe(false);
  });

  test("never shows the raw command-line mark, even collapsed to one line", () => {
    expect(titleText(`${CLI_MARK} Fix the login`)).toBe("Fix the login");
    expect(titleText(`${CLI_MARK}\nFix the login`)).toBe("Fix the login");
    const base = { first_prompt: null, first_tool: null, main_agent: null, project_cwd: null };
    expect(deriveTitle({ ...base, title: `${CLI_MARK} Fix the login` }, true).title).toBe("Fix the login");
    const [row] = outsideSessions([{ id: SID, title: `${CLI_MARK} Fix the login`, project_cwd: "/w", last_ts: null } as never], null, []);
    expect(row!.title).toBe("Fix the login");
  });
});

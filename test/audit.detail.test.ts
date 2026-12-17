import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { auditDetail, COMMAND_MAX, readLogDetail, shownPath } from "../src/policy/audit.detail.ts";
import { checkLogDetail } from "../src/commands/doctor.policy.ts";
import { loadConfig, logDetailOf } from "../src/config/config.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const project = () => join(ctx.home, "work", "claude-smart-model");
const env = () => ({ CLAUDE_PROJECT_DIR: project(), CLAUDE_MANAGER_HOST_SESSION: "mgr-1" });
const bash = (command: string, over: Record<string, unknown> = {}) =>
  ({ session_id: "s1", agent_id: "a1", agent_type: "releaser", tool_name: "Bash", tool_input: { command }, cwd: project(), ...over });

describe("readLogDetail", () => {
  const write = (text: string) => {
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(join(ctx.app, "config.json"), text);
  };
  test("no config and no key read as full; a set value is used", () => {
    expect(readLogDetail()).toBe("full");
    write("{}");
    expect(readLogDetail()).toBe("full");
    write(JSON.stringify({ logDetail: "basic" }));
    expect(readLogDetail()).toBe("basic");
  });
  test("an unknown value or a broken file reads as the default, as the page reads it; doctor warns about the value", async () => {
    write(JSON.stringify({ logDetail: "everything" }));
    expect(readLogDetail()).toBe("full");
    expect(logDetailOf(await loadConfig())).toBe("full");
    expect(await checkLogDetail()).toEqual([{ ok: "warn", label: expect.stringContaining('logDetail "everything" in config.json is not full, basic, off') }]);
    write(JSON.stringify({ logDetail: "basic" }));
    expect(await checkLogDetail()).toEqual([]);
    write("{not json");
    expect(readLogDetail()).toBe("full");
  });
});

describe("auditDetail", () => {
  test("full: project, the deleted folder relative to the project, a redacted command, the manager", () => {
    const d = auditDetail(bash("cd x && API_KEY=abc123 rm -rf dist/qa"), "releaser", "full", env());
    expect(d).toEqual({ project: project(), tool: "Bash", manager: "mgr-1", target: join("dist", "qa"), command: "cd x && API_KEY=*** rm -rf dist/qa" });
  });

  test("basic: names only and no command", () => {
    const d = auditDetail(bash("API_KEY=abc123 rm -rf dist/qa"), "releaser", "basic", env());
    expect(d).toEqual({ project: "claude-smart-model", tool: "Bash", manager: "mgr-1", target: "qa" });
    expect(JSON.stringify(d)).not.toContain("abc123");
  });

  test("telegram send keeps only the length of its text, at full and basic", () => {
    for (const level of ["full", "basic"] as const) {
      for (const cmd of ['claude-manager telegram send --text "launch plan for friday"', "bunx claude-manager telegram send --text=hello", "cd x && claude-manager telegram send --json --text 'plan b'"]) {
        const d = auditDetail(bash(cmd), "manager", level, env());
        expect(d?.command).toMatch(/^claude-manager telegram send \(\d+ chars\)$/);
        expect(JSON.stringify(d)).not.toMatch(/plan|friday|hello/);
      }
    }
    expect(auditDetail(bash('claude-manager telegram send --text "launch plan for friday"'), "manager", "full", env())?.command).toBe("claude-manager telegram send (22 chars)");
    expect(auditDetail(bash("ls"), "manager", "full", env())?.command).toBe("ls");
  });

  test("off: nothing", () => {
    expect(auditDetail(bash("rm -rf dist/qa"), "releaser", "off", env())).toBeNull();
  });

  test("file tools name the file; outside the project it is shown under ~ or absolute", () => {
    const edit = (file_path: string) => auditDetail({ tool_name: "Edit", tool_input: { file_path }, cwd: project() }, "coder", "full", {});
    expect(edit(join(project(), "src/a.ts"))?.target).toBe(join("src", "a.ts")); // the platform's separator
    expect(edit(join(ctx.home, ".env"))?.target).toBe(`~${sep}.env`);
    expect(edit(resolve("/etc/hosts"))?.target).toBe(resolve("/etc/hosts")); // Windows: on the current drive
  });

  test("the web shows the host only (a query string can carry a token); MCP keeps its full tool name", () => {
    expect(auditDetail({ tool_name: "WebFetch", tool_input: { url: "https://api.example.com/x?token=abc" } }, "coder", "full", {})).toEqual({ tool: "WebFetch", target: "api.example.com" });
    expect(auditDetail({ tool_name: "mcp__github__create_issue", tool_input: {} }, "coder", "full", {})?.tool).toBe("mcp__github__create_issue");
  });

  test("an agent the policy did not know keeps its own name; a long command is capped", () => {
    const d = auditDetail(bash(`echo ${"y".repeat(500)}`, { agent_type: "general-purpose" }), "unknown", "full", {});
    expect(d?.agent).toBe("general-purpose");
    expect(d?.command).toHaveLength(COMMAND_MAX);
  });

  test("target and project are redacted like the command", () => {
    const d = auditDetail({ tool_name: "Read", tool_input: { file_path: join(project(), "TOKEN=abc123/x.txt") }, cwd: project() }, "coder", "full", { CLAUDE_PROJECT_DIR: project() });
    expect(d?.target).toBe("TOKEN=***");
    expect(JSON.stringify(d)).not.toContain("abc123");
  });

  test("shownPath", () => {
    expect(shownPath(".", project(), project())).toBe(".");
    expect(shownPath("../other", project(), project())).toBe(`~${sep}${join("work", "other")}`);
  });
});

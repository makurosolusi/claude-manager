import { describe, expect, test } from "bun:test";
import { parseConfig } from "../src/config/config.store.ts";
import { resolveRoles } from "../src/roles/roles.registry.ts";
import { accessOf, auditSnapshot } from "../src/tools/tools.access.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const custom = { tier: "balanced", description: "may use the whole toolbox" } as const;
const configOf = (stored: object) => parseConfig(JSON.stringify(stored), "config.json");
const config = configOf({ policy: { protect: "ask" }, customRoles: { helper: custom, narrow: { ...custom, tools: ["Read", "Bash(git:*)", "mcp__github"] } } });
const role = (name: string) => resolveRoles(config).find((r) => r.name === name)!;
const access = (name: string, tool: string, c = config) => accessOf(auditSnapshot(c), role(name), tool);

describe("who may use a tool", () => {
  test("the tool list decides first: allowlist, denylist and whole MCP servers", () => {
    expect(access("narrow", "Read")).toBe("yes");
    expect(access("narrow", "Write")).toBe("no");
    expect(access("narrow", "Bash")).not.toBe("no");
    expect(access("narrow", "mcp__github__search")).toBe("yes");
    expect(access("narrow", "mcp__cm__usage")).toBe("no");
    expect(access("coder", "Agent")).toBe("no");
    expect(access("coder", "mcp__cm__usage")).toBe("no");
    expect(access("helper", "mcp__cm__usage")).toBe("yes");
  });

  test("reading tools stay open to a helper under protection", () => {
    for (const tool of ["Read", "Grep", "Glob"]) expect([tool, access("coder", tool)]).toEqual([tool, "yes"]);
  });

  test("the fixed helper refusals apply to helpers, not to the manager", () => {
    for (const tool of ["mcp__cm__owner_question", "mcp__cm__chat_recall", "mcp__cm__telegram_send"]) {
      expect([tool, access("helper", tool)]).toEqual([tool, "no"]);
      expect([tool, access("manager", tool)]).toEqual([tool, "yes"]);
    }
  });

  test("a tool a helper may read but not change shows ask, never no", () => {
    expect(access("helper", "mcp__cm__sleep")).toBe("ask");
    expect(access("manager", "mcp__cm__sleep")).toBe("yes");
  });

  test("a helper's need for its manager's OK is ask; without protection only the tool list counts", () => {
    const strict = configOf({ policy: { protect: "manager", overrides: { coder: { web: "ask" } } } });
    expect(access("coder", "WebFetch", strict)).toBe("ask");
    const off = configOf({});
    expect(access("coder", "Bash", off)).toBe("yes");
    expect(access("coder", "Agent", off)).toBe("no");
  });
});

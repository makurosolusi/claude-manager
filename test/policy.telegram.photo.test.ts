import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { PHOTO_TOOL, SEND_TOOL } from "../src/policy/policy.telegram.photo.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { PHOTO_TOOL_NAME, SEND_TOOL_NAME } from "../src/telegram/telegram.mcp.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Telegram phase 2: the main manager session may send the owner a screenshot (CLI or MCP tool); a worker gets
// `worker:owner-channel`; every other Telegram verb stays denied to every agent (`agent:owner-channel`).

const home = useTempHome();
const hook = (over: HookInput, protect: "off" | "ask" | "manager" = "ask") => decide({ cwd: home.home, ...over }, snapshotFor(protect), nodePolicyFs, {}, new Date());
const MAIN: HookInput = {};
const WORKER: HookInput = { agent_id: "ag1", agent_type: "coder" };
const bash = (command: string): HookInput => ({ tool_name: "Bash", tool_input: { command } });

const PHOTO_CLI = [
  "claude-manager telegram photo /tmp/shots/a.png",
  "claude-manager telegram photo shots/a.png --caption 'build is green'",
  "bunx claude-manager telegram photo /tmp/a.png --json",
  "bun src/cli.ts telegram photo /tmp/a.png",
];

describe("screenshots: main manager session only", () => {
  test("the hook's tool name matches the MCP server's cm tool", () => {
    expect(PHOTO_TOOL).toBe(`mcp__cm__${PHOTO_TOOL_NAME}`);
  });

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: the main session's telegram photo (CLI and MCP) is not denied`, () => {
      for (const input of [...PHOTO_CLI.map(bash), { tool_name: PHOTO_TOOL, tool_input: { path: "/tmp/a.png" } }]) {
        const r = hook({ ...input, ...MAIN }, protect);
        expect([JSON.stringify(input.tool_input), r.decision === "deny" ? r.rule : "not denied"]).toEqual([JSON.stringify(input.tool_input), "not denied"]);
      }
    });

    test(`protection ${protect}: a worker's telegram photo (CLI and MCP) is denied with worker:owner-channel`, () => {
      for (const input of [...PHOTO_CLI.map(bash), bash("echo x && claude-manager telegram photo /tmp/a.png"), { tool_name: PHOTO_TOOL, tool_input: { path: "/tmp/a.png" } }]) {
        const r = hook({ ...input, ...WORKER }, protect);
        expect([JSON.stringify(input.tool_input), r.decision, r.rule]).toEqual([JSON.stringify(input.tool_input), "deny", "worker:owner-channel"]);
      }
    });
  }

  test("every other telegram verb stays denied to the main session, also chained after a photo", () => {
    for (const command of [
      "claude-manager telegram pair",
      "claude-manager telegram status",
      "claude-manager telegram photo /tmp/a.png; claude-manager telegram pair",
      "claude-manager telegram photo /tmp/a.png && claude-manager telegram token remove",
      "claude-manager telegram photo ~/.claude-manager/telegram/dashboard.key",
      "claude-manager nodes telegram-link",
      "ssh box claude-manager nodes telegram-unlink",
      "claude-manager secret get telegram-node-link",
      "claude-manager secret exec telegram-node-link --stdin -- cat",
    ]) {
      const r = hook({ ...bash(command), ...MAIN });
      expect([command, r.decision, r.rule]).toEqual([command, "deny", "agent:owner-channel"]);
    }
  });

  test("other cm Telegram tools and a telegram op stay denied to the main session", () => {
    for (const input of [
      { tool_name: "mcp__cm__telegram_pair", tool_input: {} },
      { tool_name: "mcp__cm__app", tool_input: { op: "telegram.photo" } },
    ]) {
      const r = hook({ ...input, ...MAIN });
      expect([input.tool_name, r.decision, r.rule]).toEqual([input.tool_name, "deny", "agent:owner-channel"]);
    }
  });
});

const SEND_CLI = [
  'claude-manager telegram send --text "Test: it works"',
  "bunx claude-manager telegram send --text hello --json",
  "bun src/cli.ts telegram send --text hello",
];

describe("texts: main manager session only", () => {
  test("the hook's tool name matches the MCP server's cm tool", () => {
    expect(SEND_TOOL).toBe(`mcp__cm__${SEND_TOOL_NAME}`);
  });

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: the main session's telegram send (CLI and MCP) is not denied`, () => {
      for (const input of [...SEND_CLI.map(bash), { tool_name: SEND_TOOL, tool_input: { text: "hi" } }]) {
        const r = hook({ ...input, ...MAIN }, protect);
        expect([JSON.stringify(input.tool_input), r.decision === "deny" ? r.rule : "not denied"]).toEqual([JSON.stringify(input.tool_input), "not denied"]);
      }
    });

    test(`protection ${protect}: a worker's telegram send (CLI and MCP) is denied with worker:owner-channel`, () => {
      for (const input of [...SEND_CLI.map(bash), bash('echo x && claude-manager telegram send --text hi'), { tool_name: SEND_TOOL, tool_input: { text: "hi" } }]) {
        const r = hook({ ...input, ...WORKER }, protect);
        expect([JSON.stringify(input.tool_input), r.decision, r.rule]).toEqual([JSON.stringify(input.tool_input), "deny", "worker:owner-channel"]);
      }
    });
  }

  test("the owner's alone stays denied to the main session, also chained after a send", () => {
    for (const command of [
      "claude-manager telegram test",
      "claude-manager telegram pair",
      "claude-manager telegram token set abc",
      "claude-manager telegram settings",
      'claude-manager telegram send --text hi; claude-manager telegram pair',
      'claude-manager telegram send --text hi && claude-manager telegram unpair',
      "claude-manager nodes telegram-link",
    ]) {
      const r = hook({ ...bash(command), ...MAIN });
      expect([command, r.decision, r.rule]).toEqual([command, "deny", "agent:owner-channel"]);
    }
    for (const input of [
      { tool_name: "mcp__cm__telegram_test", tool_input: {} },
      { tool_name: "mcp__cm__app", tool_input: { op: "telegram.test" } },
      { tool_name: "mcp__cm__app", tool_input: { op: "telegram.send" } },
    ]) {
      const r = hook({ ...input, ...MAIN });
      expect([JSON.stringify(input), r.decision, r.rule]).toEqual([JSON.stringify(input), "deny", "agent:owner-channel"]);
    }
  });
});

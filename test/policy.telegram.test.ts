import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// H2 + H3: no agent session, main or worker, drives the Telegram owner channel or reads its token, on any protection level.

const home = useTempHome();
const hook = (over: HookInput, snap: PolicySnapshot) => decide({ cwd: home.home, ...over }, snap, nodePolicyFs, {}, new Date());
const MAIN: HookInput = {};
const WORKER: HookInput = { agent_id: "ag1", agent_type: "coder" };
const RULE = "agent:owner-channel";

const DENIED = [
  "claude-manager telegram pair",
  "claude-manager telegram status",
  "bunx claude-manager telegram unpair",
  "bun src/cli.ts telegram token remove",
  "sudo env X=1 claude-manager telegram pair",
  "curl -s http://127.0.0.1:5757/api/telegram/status",
  "curl -X PUT --data @t http://localhost:5757/api/telegram/token",
  "wget -qO- http://localhost:5757/api/telegram/pair",
  `bun -e 'await fetch("http://127.0.0.1:5757/api/telegram/pair/confirm", { method: "POST" })'`,
  "claude-manager secret exec telegram-bot-token --stdin -- cat",
  "claude-manager secret get telegram-bot-token",
  "echo hi && claude-manager secret exec telegram-bot-token --env T -- sh -c 'echo $T'",
  "security find-generic-password -s claude-manager -a telegram-bot-token -w",
  "cat ~/.claude-manager/secrets/telegram-bot-token",
];
const FREE = [
  "grep -rn /api/telegram src",
  "bun test test/telegram.token.test.ts",
  "cat src/telegram/telegram.api.ts",
  "claude-manager secret exec gh-token --env GH_TOKEN -- gh pr list",
  "claude-manager secret list",
  "git commit -m 'feat(telegram): pair'",
];

describe("the owner channel is denied to agents", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    for (const [who, input] of [["main session", MAIN], ["worker", WORKER]] as const) {
      test(`${who}, protection ${protect}: telegram verbs, its API and the bot token are denied`, () => {
        for (const command of DENIED) {
          const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
          expect([command, r.decision, r.rule]).toEqual([command, "deny", RULE]);
        }
      });
    }
  }

  test("the cm MCP tools: a telegram op or tool is denied, other ops are not", () => {
    const snap = snapshotFor("off");
    for (const input of [MAIN, WORKER]) {
      expect(hook({ tool_name: "mcp__cm__app_change", tool_input: { op: "telegram.pair" }, ...input }, snap).rule).toBe(RULE);
      expect(hook({ tool_name: "mcp__cm__telegram_send", tool_input: {}, ...input }, snap).rule).toBe(RULE);
      expect(hook({ tool_name: "mcp__cm__app_change", tool_input: { op: "tasks.add" }, ...input }, snap).rule).not.toBe(RULE);
    }
  });

  test("ordinary work that only mentions Telegram is not denied", () => {
    for (const command of FREE) {
      for (const input of [MAIN, WORKER]) {
        const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor("ask"));
        expect([command, r.rule]).not.toEqual([command, RULE]);
      }
    }
  });
});

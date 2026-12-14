import { expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// `nodes telegram-link` / `telegram-unlink` store or drop a node's Telegram bot token: owner-only, like `nodes feedback-token`.

const home = useTempHome();
const hook = (over: HookInput, snap: PolicySnapshot) => decide({ cwd: home.home, ...over }, snap, nodePolicyFs, {}, new Date());
const WHO: HookInput[] = [{}, { agent_id: "ag1", agent_type: "coder" }];

const DENIED = ["telegram-link", "telegram-unlink"].flatMap((verb) => [
  `echo '{}' | claude-manager nodes ${verb}`,
  `claude-manager nodes ${verb}`,
  `bunx claude-manager nodes ${verb}`,
  `bun src/cli.ts nodes ${verb} < /tmp/link.json`,
  `ssh box claude-manager nodes ${verb}`,
  `echo '{}' | ssh box 'claude-manager nodes ${verb}'`,
  `ssh box "env -u CLAUDECODE claude-manager nodes '${verb}'"`,
  `sh -c 'claude-manager nodes ${verb}'`,
  `bash -c "cd /tmp && claude-manager nodes ${verb}"`,
]);

test("agents (main session and workers) are denied the node Telegram link verbs at every protection level", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    for (const input of WHO) {
      for (const command of DENIED) {
        const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
        expect([command, r.decision, r.rule]).toEqual([command, "deny", "agent:owner-channel"]);
      }
    }
  }
});

test("reading about the verbs or the node status stays allowed", () => {
  for (const command of ["grep -rn telegram-link src", "claude-manager nodes status --json", "bun test test/nodes.telegram.command.test.ts"]) {
    const r = hook({ tool_name: "Bash", tool_input: { command } }, snapshotFor("off"));
    expect([command, r.decision]).not.toEqual([command, "deny"]);
  }
});

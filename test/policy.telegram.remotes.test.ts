import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Part C: the remotes link routes and verbs carry the bot token, so every agent session, main or worker, is denied them.

const home = useTempHome();
const MAIN: HookInput = {};
const WORKER: HookInput = { agent_id: "ag1", agent_type: "coder" };
const DENIED = [
  "curl -X POST http://127.0.0.1:5757/api/telegram/remotes/link",
  "curl -X POST -d '{\"nodes\":[\"box\"]}' http://localhost:5757/api/telegram/remotes/unlink",
  "curl -X PUT -d '{\"key\":\"screenshots\",\"value\":\"send\"}' http://127.0.0.1:5757/api/telegram/settings",
  "echo '{}' | ssh box claude-manager nodes telegram-link",
  "ssh box 'claude-manager nodes telegram-unlink'",
  "claude-manager secret get telegram-node-link",
];

describe("remote links are denied to agents", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: the remotes routes, the node link verbs and the node secret`, () => {
      for (const command of DENIED) {
        for (const input of [MAIN, WORKER]) {
          const r = decide({ cwd: home.home, tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect), nodePolicyFs, {}, new Date());
          expect([command, r.decision]).toEqual([command, "deny"]);
        }
      }
    });
  }
});

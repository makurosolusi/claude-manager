import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { peersCommand } from "../src/peers/peers.command.ts";

// Linking devices is the owner's: the policy hook asks about it (never lets an agent through silently), the command refuses an agent itself.

const home = useTempHome();
const hook = (command: string) => decide({ cwd: home.home, tool_name: "Bash", tool_input: { command } } as HookInput, snapshotFor("ask"), nodePolicyFs, {}, new Date());

describe("peers owner-only verbs", () => {
  for (const verb of ["invite", "invite --mine", "join cm-link:AAAAAAAAAAAAAAAA-BBBBBBBBBBBBBBBB", "block beta", "unblock beta", "unlink beta", "name laptop", "post T1 --text hi", "hide billing", "message beta/M1", "read T1 --all"]) {
    test(`the hook asks about \`peers ${verb}\` from a session`, () => {
      expect(hook(`claude-manager peers ${verb}`).decision).toBe("ask");
    });
  }

  test("reading is free: list, whoami and help", () => {
    for (const verb of ["list", "whoami", "list --json", "help", "contacts", "find billing", "call beta:billing", "read", "send T1 --text hi", "open beta:billing --text hi"]) expect(hook(`claude-manager peers ${verb}`).decision).toBe("default");
  });

  test("the command itself refuses an agent caller before touching anything", async () => {
    const was = process.env.CLAUDECODE;
    process.env.CLAUDECODE = "1";
    try {
      for (const verb of ["invite", "join", "block", "unblock", "unlink", "name", "post", "hide"]) await expect(peersCommand.run([verb, "x"])).rejects.toThrow(/owner-only/);
    } finally {
      if (was === undefined) delete process.env.CLAUDECODE; else process.env.CLAUDECODE = was;
    }
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfigSync } from "../src/config/config.store.ts";
import { buildTools } from "../src/mcp/mcp.tools.ts";
import { roleFile } from "../src/nodes/nodes.role.ts";
import { openPeersDb } from "../src/peers/peers.db.ts";
import { claudeToolNames } from "../src/tools/tools.list.ts";
import { DOES_MAX, EXTRA_BUILTINS, REGISTRY } from "../src/tools/tools.registry.ts";
import { TOOL_GROUPS } from "../src/tools/tools.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

/** Every claude-manager tool of every central role, on a machine that is a node and uses linked devices, so none is left out. */
function realCmNames(): string[] {
  const deps = { managerId: "", loadConfig: loadConfigSync, call: () => Promise.reject(new Error("never called")) };
  const names = (["central", "member", "none"] as const).flatMap((role) => buildTools(deps, true, role).map((t) => `mcp__cm__${t.name}`));
  return [...new Set(names)];
}

beforeEach(() => {
  mkdirSync(dirname(roleFile()), { recursive: true });
  writeFileSync(roleFile(), JSON.stringify({ protocol: 1, role: "node", nodeName: "n1", principals: [] }));
  openPeersDb().close();
});

describe("tools registry", () => {
  test("describes every tool that exists", () => {
    const real = realCmNames();
    expect(real).toContain("mcp__cm__node_report");
    expect(real).toContain("mcp__cm__peer_send");
    expect([...real, ...claudeToolNames()].filter((n) => !REGISTRY.has(n))).toEqual([]);
  });

  test("has no stale entry", () => {
    const known = new Set([...realCmNames(), ...claudeToolNames()]);
    expect([...REGISTRY.keys()].filter((n) => !known.has(n))).toEqual([]);
    expect(EXTRA_BUILTINS.filter((n) => !REGISTRY.has(n))).toEqual([]);
  });

  test("says in both languages, shortly, what each tool does", () => {
    for (const e of REGISTRY.values()) {
      expect(TOOL_GROUPS).toContain(e.group);
      expect([e.name, e.reach.length > 0]).toEqual([e.name, true]);
      for (const text of [e.does.en, e.does.id]) {
        expect([e.name, text.length > 0 && text.length <= DOES_MAX]).toEqual([e.name, true]);
        if (e.origin === "cm") expect([e.name, new RegExp(`\\b${e.name.slice("mcp__cm__".length)}\\b`, "i").test(text)]).toEqual([e.name, false]);
      }
    }
  });

  test("uses the app's own words", () => {
    const banned = /asisten|obrolan|peramban|assistant/i;
    const off = [...REGISTRY.values()].filter((e) => banned.test(e.does.en) || banned.test(e.does.id));
    expect(off.map((e) => e.name)).toEqual([]);
  });
});

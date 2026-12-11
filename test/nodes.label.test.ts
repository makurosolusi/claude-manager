import { describe, expect, spyOn, test } from "bun:test";
import { nodesCommand } from "../src/nodes/nodes.command.ts";
import { hostLabels } from "../src/nodes/remotes.names.ts";
import { useTempHome } from "./test.home.ts";

// `nodes label <label>` on a remote: the laptop registers the <label>.localhost name its dashboard may answer to.

useTempHome(); // also clears CLAUDECODE between tests

const nodeCmd = async (...args: string[]) => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    return { code: await nodesCommand.run(args), out: log.mock.calls.map((c) => String(c[0])).join("\n") };
  } finally {
    log.mockRestore();
  }
};

describe("nodes label", () => {
  test("registers a label; --json lists them, newest last", async () => {
    expect((await nodeCmd("label", "noc-1")).code).toBe(0);
    expect(hostLabels().has("noc-1")).toBe(true);
    expect(JSON.parse((await nodeCmd("label", "office", "--json")).out)).toEqual({ labels: ["noc-1", "office"] });
  });

  test("refuses an invalid label, a missing one and an agent caller", async () => {
    await expect(nodeCmd("label", "Evil.com")).rejects.toThrow(/invalid label/);
    await expect(nodeCmd("label")).rejects.toThrow(/expected one <label>/);
    process.env.CLAUDECODE = "1";
    await expect(nodeCmd("label", "noc-2")).rejects.toThrow(/owner-only/);
    expect(hostLabels().has("noc-2")).toBe(false);
  });
});

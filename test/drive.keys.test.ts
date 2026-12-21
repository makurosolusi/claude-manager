import { expect, test } from "bun:test";
import { runDrive } from "../src/commands/drive.command.ts";
import { DRIVE_KEYS, type DriveResult } from "../src/host/drive.types.ts";
import { driveArgs } from "../src/host/host.drive.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { driveTool } from "../src/mcp/mcp.drive.ts";

// #266: submit on type and the key op on the host, the drive_dashboard tool and the drive command.

test("the host takes submit with type only and a key op with Enter, Tab or Escape (target optional)", () => {
  expect(driveArgs({ op: "type", target: "textbox:Address", value: "https://github.com", submit: true }))
    .toEqual({ args: { op: "type", target: "textbox:Address", value: "https://github.com", submit: true } });
  expect(driveArgs({ op: "type", target: "textbox:Address", value: "https://github.com\n" })).toEqual({ args: { op: "type", target: "textbox:Address", value: "https://github.com\n" } });
  expect(driveArgs({ op: "key", key: "Enter" })).toEqual({ args: { op: "key", key: "Enter" } });
  expect(driveArgs({ op: "key", key: "Escape", target: "textbox:Search" })).toEqual({ args: { op: "key", key: "Escape", target: "textbox:Search" } });
  expect(driveArgs({ op: "plan", steps: [{ op: "type", target: "textbox:Address", value: "x", submit: true }, { op: "key", key: "Tab" }] })).toMatchObject({ args: { op: "plan" } });
  for (const bad of [{ op: "key" }, { op: "key", key: "F5" }, { op: "key", key: "Control+w" }, { op: "click", target: "x", key: "Enter" }, { op: "click", target: "x", submit: true }, { op: "type", target: "x", value: "a", submit: "yes" }]) {
    expect(driveArgs(bad)).toHaveProperty("error");
  }
  expect(DRIVE_KEYS).toEqual(["Enter", "Tab", "Escape"]);
});

test("the tool schema has submit and key, passes them on, and tells managers to check effect", async () => {
  const calls: HostCall[] = [];
  const res: DriveResult = { ok: true, done: "pressed Enter", effect: "none", detail: "no visible change within 1500 ms after Enter; run look to check" };
  const tool = driveTool({ managerId: "m1", call: async (r) => (calls.push(r), res) });
  const props = (tool.inputSchema as { properties: Record<string, { enum?: unknown[]; type?: unknown }> }).properties;
  expect(props.key?.enum).toEqual(["Enter", "Tab", "Escape"]);
  expect(props.submit?.type).toBe("boolean");
  expect(props.op?.enum).toContain("key");
  expect(tool.description).toContain("check effect");
  const r = await tool.handler({ op: "type", target: "textbox:Address", value: "https://github.com", submit: true });
  expect(calls[0]!.args).toEqual({ op: "type", target: "textbox:Address", value: "https://github.com", submit: true, managerId: "m1" });
  await tool.handler({ op: "key", key: "Enter" });
  expect(calls[1]!.args).toEqual({ op: "key", key: "Enter", managerId: "m1" });
  expect(JSON.parse(r.content[0]!.text)).toMatchObject({ ok: true, effect: "none" });
});

test("the command parses type --submit and key with or without a ref, and prints the effect", async () => {
  const calls: HostCall[] = [];
  let text = "";
  const d = (res: DriveResult) => ({ call: async (r: HostCall) => (calls.push(r), res), env: {}, out: (t: string) => void (text += t) });
  expect(await runDrive(["type", "textbox:Address", "https://github.com", "--submit"], d({ ok: true, done: "typed", effect: "navigated" }))).toBe(0);
  expect(calls[0]!.args).toEqual({ op: "type", target: "textbox:Address", value: "https://github.com", submit: true });
  expect(text).toContain("typed [effect: navigated]");
  text = "";
  await runDrive(["key", "Enter"], d({ ok: true, done: "pressed Enter", effect: "none", detail: "run look to check" }));
  expect(calls[1]!.args).toEqual({ op: "key", key: "Enter" });
  expect(text).toContain("pressed Enter [effect: none] (run look to check)");
  await runDrive(["key", "Escape", "textbox:Search"], d({ ok: true }));
  expect(calls[2]!.args).toEqual({ op: "key", key: "Escape", target: "textbox:Search" });
  await expect(runDrive(["key"], d({ ok: true }))).rejects.toThrow("drive key takes <key> [<target>]");
  await expect(runDrive(["key", "Enter", "a", "b"], d({ ok: true }))).rejects.toThrow("drive key takes");
  await expect(runDrive(["click", "button:Go", "--submit"], d({ ok: true }))).rejects.toThrow("--submit goes with type only");
});

import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { runTelegram } from "../src/commands/telegram.command.ts";
import type { HostCall } from "../src/host/host.types.ts";
import type { ToolDeps } from "../src/mcp/mcp.tools.ts";
import { telegramTools } from "../src/telegram/telegram.mcp.ts";

// `claude-manager telegram photo` and the `telegram_photo` MCP tool: what they send to the host.

const MANAGER = { agent: true, id: "s-1", by: "manager:s-1" }; // test-only
const OWNER = { agent: false, id: null, by: "cli" };

function harness(reply: unknown = { status: "sent", messageId: 9, as: "photo" }) {
  const calls: HostCall[] = [];
  const lines: string[] = [];
  return { calls, lines, call: async (req: HostCall) => (calls.push(req), reply), out: (l: string) => void lines.push(l) };
}

describe("telegram photo (CLI)", () => {
  test("sends the caller's manager id, the path resolved against the cwd and the caption", async () => {
    const h = harness();
    expect(await runTelegram(["photo", "shots/a.png", "--caption", "green"], { caller: MANAGER, call: h.call, cwd: "/work", out: h.out })).toBe(0);
    expect(h.calls).toEqual([{ verb: "telegram.photo", args: { managerId: "s-1", path: "/work/shots/a.png", caption: "green" } }] as HostCall[]);
    expect(h.lines).toEqual(["Sent to the owner as a photo."]);
  });

  test("--json prints the host's answer; ask mode says the owner taps Send", async () => {
    const asked = { status: "asked", expiresAt: "2026-12-14T10:30:00.000Z" };
    const h = harness(asked);
    await runTelegram(["photo", "/a.png", "--json"], { caller: MANAGER, call: h.call, out: h.out });
    expect(JSON.parse(h.lines[0]!)).toEqual(asked);
    await runTelegram(["photo", "/a.png"], { caller: MANAGER, call: h.call, out: h.out });
    expect(h.lines[1]).toMatch(/tap Send/);
  });

  test("refuses outside a manager chat, other subcommands and a missing or extra path, without calling the host", async () => {
    const h = harness();
    const cases: [string[], typeof MANAGER | typeof OWNER, RegExp][] = [
      [["photo", "/a.png"], OWNER, /manager chat/],
      [["pair"], MANAGER, /unknown telegram subcommand/],
      [["photo"], MANAGER, /one image path/],
      [["photo", "/a.png", "/b.png"], MANAGER, /one image path/],
    ];
    for (const [args, caller, why] of cases) {
      const err = await runTelegram(args, { caller, call: h.call, out: h.out }).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(CliError);
      expect((err as Error).message).toMatch(why);
    }
    expect(h.calls).toHaveLength(0);
  });
});

describe("telegram_photo (MCP)", () => {
  const tool = (call: ToolDeps["call"]) => telegramTools({ managerId: "m-1", call, loadConfig: () => ({}) as never, project: "/proj" })[0]!;

  test("calls telegram.photo as this manager with the path resolved against the project", async () => {
    const h = harness();
    const r = await tool(h.call).handler({ path: "out/shot.png", caption: "c" });
    expect(h.calls).toEqual([{ verb: "telegram.photo", args: { managerId: "m-1", path: "/proj/out/shot.png", caption: "c" } }] as HostCall[]);
    expect(JSON.stringify(r)).toContain("Sent to the owner");
  });

  test("a missing path and a host refusal come back as tool errors", async () => {
    const h = harness();
    expect(JSON.stringify(await tool(h.call).handler({}))).toContain("path is required");
    const failing = tool(async () => { throw new Error("screenshot refused: not inside"); });
    expect(JSON.stringify(await failing.handler({ path: "/a.png" }))).toContain("screenshot refused");
  });
});

describe("telegram send (CLI)", () => {
  test("sends the caller's manager id, the text and the cwd; says it is queued", async () => {
    const h = harness({ status: "queued" });
    expect(await runTelegram(["send", "--text", "Test: works"], { caller: MANAGER, call: h.call, cwd: "/work/app", out: h.out })).toBe(0);
    expect(h.calls).toEqual([{ verb: "telegram.send", args: { managerId: "s-1", text: "Test: works", cwd: "/work/app" } }] as HostCall[]);
    expect(h.lines[0]).toMatch(/Queued/);
  });

  test("not linked prints the owner's next step and exits 0; --json prints the answer", async () => {
    const next = "Telegram is not linked here. The owner links it in Settings › Telegram.";
    const h = harness({ status: "not-linked", next });
    expect(await runTelegram(["send", "--text", "hi"], { caller: MANAGER, call: h.call, out: h.out })).toBe(0);
    expect(h.lines).toEqual([next]);
    await runTelegram(["send", "--text", "hi", "--json"], { caller: MANAGER, call: h.call, out: h.out });
    expect(JSON.parse(h.lines[1]!)).toEqual({ status: "not-linked", next });
  });

  test("refuses a missing text, a stray word and a run outside a manager chat, without calling the host", async () => {
    const h = harness({ status: "queued" });
    const cases: [string[], typeof MANAGER | typeof OWNER, RegExp][] = [
      [["send"], MANAGER, /--text/],
      [["send", "--text", "  "], MANAGER, /--text/],
      [["send", "hello"], MANAGER, /--text/],
      [["send", "--text", "hi"], OWNER, /manager chat/],
    ];
    for (const [args, caller, why] of cases) {
      const err = await runTelegram(args, { caller, call: h.call, out: h.out }).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(CliError);
      expect((err as Error).message).toMatch(why);
    }
    expect(h.calls).toHaveLength(0);
  });
});

describe("telegram_send (MCP)", () => {
  const tool = (call: ToolDeps["call"]) => telegramTools({ managerId: "m-1", call, loadConfig: () => ({}) as never, project: "/proj" }).find((t) => t.name === "telegram_send")!;

  test("is described for a test or a result, to the owner's linked Telegram", () => {
    expect(tool(async () => ({})).description).toMatch(/Send the owner a short text on his linked Telegram, e\.g\. a test or a result/);
  });

  test("calls telegram.send as this manager with the project folder", async () => {
    const h = harness({ status: "queued" });
    const r = await tool(h.call).handler({ text: " hello " });
    expect(h.calls).toEqual([{ verb: "telegram.send", args: { managerId: "m-1", text: "hello", cwd: "/proj" } }] as HostCall[]);
    expect(JSON.stringify(r)).toContain("Queued");
  });

  test("not linked comes back with the owner's next step; an empty text and a host refusal are tool errors", async () => {
    const h = harness({ status: "not-linked", next: "Link it in Settings › Telegram." });
    expect(JSON.stringify(await tool(h.call).handler({ text: "hi" }))).toContain("Settings › Telegram");
    expect(JSON.stringify(await tool(h.call).handler({ text: " " }))).toContain("text is required");
    const failing = tool(async () => { throw new Error("at most 20 texts an hour"); });
    expect(JSON.stringify(await failing.handler({ text: "hi" }))).toContain("at most 20");
  });
});

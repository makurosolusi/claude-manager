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

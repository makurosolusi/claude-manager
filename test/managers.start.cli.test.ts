import { afterEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { runGroup } from "../src/commands/app.command.ts";
import { parseOp } from "../src/control/control.cli.ts";
import { findOp } from "../src/control/ops.catalog.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const MID = "4b0cf840-1111-4222-8333-444455556666"; // test-only
const calls: { verb: string; args: Record<string, unknown> }[] = [];
let host: { stop(): void } | null = null;
afterEach(() => { host?.stop(); host = null; calls.length = 0; });

function startHost(managers: unknown[]) {
  const on = (verb: string, r: unknown) => (args: unknown) => { calls.push({ verb, args: args as Record<string, unknown> }); return r; };
  host = serveHost({ handlers: { list: on("list", { managers }), start: on("start", { id: MID }) } as unknown as HostHandlers, log: () => {} });
}
async function cli(args: string[]) {
  const lines: string[] = [];
  const deps = { out: (t: string) => void lines.push(t), env: {}, ask: null, ensure: (async () => ({})) as never };
  try {
    return { code: await runGroup("managers", args, deps), text: lines.join("\n") };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return { code: err.exitCode, text: err.message };
  }
}
const live = () => ({ id: MID, cwd: ctx.home, projectKey: projectKeyOf(ctx.home), pinned: false, status: "waiting", label: "office · shop", createdAt: "2026-12-01T00:00:00Z", lastEventAt: null });
const starts = () => calls.filter((c) => c.verb === "start");

describe("managers start with a live manager in the project", () => {
  test("refuses in one line naming it, and starts nothing", async () => {
    startHost([live()]);
    const r = await cli(["start", "--cwd", ctx.home]);
    expect(r.code).toBe(1);
    expect(r.text).toBe("managers.start: office · shop is already running in this project. Add --new to start another manager anyway.");
    expect(starts()).toHaveLength(0);
  });

  for (const flag of ["--new", "--yes"]) {
    test(`${flag} starts exactly one`, async () => {
      startHost([live()]);
      expect((await cli(["start", "--cwd", ctx.home, flag])).code).toBe(0);
      expect(starts()).toHaveLength(1);
      expect(starts()[0]!.args).not.toHaveProperty("confirmNew");
    });
  }

  test("no live manager: starts without a flag", async () => {
    startHost([]);
    expect((await cli(["start", "--cwd", ctx.home])).code).toBe(0);
    expect(starts()).toHaveLength(1);
  });
});

describe("bare yes/no flags", () => {
  const start = findOp("managers.start")!;
  test("a consent flag alone means true, before another flag or at the end; --yes sets it too", () => {
    expect(parseOp(start, ["--new"]).values).toEqual({ new: "true" });
    expect(parseOp(start, ["--new", "--cwd", "/p"]).values).toEqual({ new: "true", cwd: "/p" });
    expect(parseOp(start, ["--new", "false"]).values).toEqual({ new: "false" });
    expect(parseOp(start, ["--yes"]).values).toEqual({ new: true });
    expect(parseOp(start, ["--yes", "--new", "false"]).values).toEqual({ new: "false" });
  });

  test("other bools keep needing a value: --enabled or --separate alone is still a usage error", () => {
    expect(() => parseOp(findOp("claude.mcp-toggle")!, ["--name", "x", "--enabled"])).toThrow(/enabled/);
    expect(() => parseOp(start, ["--separate"])).toThrow(/separate/);
    expect(parseOp(findOp("claude.mcp-toggle")!, ["--name", "x", "--enabled", "true"]).values).toMatchObject({ enabled: "true" });
  });
});

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runWorkers, type WorkersDeps } from "../src/commands/workers.command.ts";
import { hostCall, HostCallError, HostDownError } from "../src/host/host.client.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { sockIn } from "./test.platform.ts";

const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const noEnsure = async () => ({ started: false, pid: 1 });
const w1 = { taskId: "t-one", agentId: "a1", type: "coder", status: "running", unsafe: true, lastTool: "Edit" };
const w2 = { taskId: "t-two", agentId: "a2", type: "reviewer", status: "paused", unsafe: false, lastTool: null };

/** The host stubbed at the call seam; `reply` answers workers.control. */
function setup(o: { reply?: (args: Record<string, unknown>) => unknown; tty?: boolean; answer?: string; ensure?: WorkersDeps["ensure"] } = {}) {
  const calls: Array<{ verb: string; args: Record<string, unknown> }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const deps: WorkersDeps = {
    ensure: o.ensure ?? noEnsure,
    tty: o.tty ?? false,
    out: (t) => void out.push(t),
    err: (t) => void err.push(t),
    ask: async (q) => (asked.push(q), o.answer ?? ""),
    call: async (req) => {
      const r = req as { verb: string; args: Record<string, unknown> };
      calls.push(r);
      if (r.verb === "list") return { managers: [{ id: MID }] };
      if (r.verb === "workers.list") return { workers: [w1, w2] };
      const reply = o.reply ? o.reply(r.args) : { results: [{ taskId: "t-one", outcome: "stopped" }] };
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { deps, calls, out: () => out.join("\n"), err: () => err.join("\n"), asked };
}

/** A real `serveHost` on a temp socket with stub handlers; the CLI reaches it through the real `hostCall`. */
const roots: string[] = [];
const servers: Array<{ stop: () => void }> = [];
afterAll(() => {
  for (const s of servers) s.stop();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
function realHost(control: (args: Record<string, unknown>) => unknown) {
  const dir = mkdtempSync(join(tmpdir(), "wc-"));
  roots.push(dir);
  const path = sockIn(dir, "h.sock");
  const calls: Array<{ verb: string; args: unknown }> = [];
  const handlers = {
    list: () => ({ managers: [{ id: MID }] }),
    "workers.list": (args: unknown) => (calls.push({ verb: "workers.list", args }), { workers: [w1, w2] }),
    "workers.control": (args: unknown) => (calls.push({ verb: "workers.control", args }), control(args as Record<string, unknown>)),
  } as unknown as HostHandlers;
  servers.push(serveHost({ handlers, path, log: () => {} }));
  const out: string[] = [];
  const err: string[] = [];
  const deps: WorkersDeps = { ensure: noEnsure, tty: false, out: (t) => void out.push(t), err: (t) => void err.push(t), call: (req) => hostCall(req as HostCall, { path }) };
  return { deps, calls, out: () => out.join("\n"), err: () => err.join("\n") };
}

describe("workers against a real host socket", () => {
  test("list prints the table from workers.list, and no id walks list then workers.list", async () => {
    const h = realHost(() => ({ results: [] }));
    expect(await runWorkers([MID], h.deps)).toBe(0);
    expect(h.out().split("\n")[1]).toMatch(/^coder\s+running\s+yes\s+Edit\s+t-one$/);
    expect(await runWorkers([], h.deps)).toBe(0);
    expect(h.out()).toContain(`manager ${MID}`);
    expect(h.calls.map((c) => c.verb)).toEqual(["workers.list", "workers.list"]);
  });
  test("stop sends by = cli over the wire and prints the outcome", async () => {
    const h = realHost(() => ({ results: [{ taskId: "t-one", outcome: "stopped" }] }));
    expect(await runWorkers(["stop", MID, "t-one"], h.deps)).toBe(0);
    expect(h.calls).toEqual([{ verb: "workers.control", args: { managerId: MID, taskId: "t-one", action: "stop", by: "cli" } }]);
    expect(h.out()).toBe("t-one stopped");
  });
  test("--all with one refused result prints it and exits 1", async () => {
    const h = realHost(() => ({ results: [{ taskId: "t-one", outcome: "stopped" }, { taskId: "t-two", outcome: "refused", reason: "unsafe, use --force" }] }));
    expect(await runWorkers(["stop", MID, "--all", "--yes"], h.deps)).toBe(1);
    expect(h.out()).toBe("t-one stopped\nt-two refused (unsafe, use --force)");
  });
  test("a terminal-mode manager (host 501) exits 1 with the message", async () => {
    const h = realHost(() => { throw new CliError("no live host child (terminal mode)", 501, "conflict"); });
    expect(await runWorkers(["pause", MID, "t-one"], h.deps)).toBe(1);
    expect(h.err()).toContain("terminal mode");
  });
});

describe("workers list", () => {
  test("prints a table with type, status, unsafe, lastTool and task id", async () => {
    const s = setup();
    expect(await runWorkers([MID], s.deps)).toBe(0);
    const lines = s.out().split("\n");
    expect(lines[0]).toMatch(/^TYPE\s+STATUS\s+UNSAFE\s+LASTTOOL\s+TASK$/);
    expect(lines[1]).toMatch(/^coder\s+running\s+yes\s+Edit\s+t-one$/);
    expect(lines[2]).toMatch(/^reviewer\s+paused\s+no\s+-\s+t-two$/);
    expect(s.calls).toEqual([{ verb: "workers.list", args: { managerId: MID } }]);
  });
  test("no id lists every manager through list then workers.list", async () => {
    const s = setup();
    expect(await runWorkers([], s.deps)).toBe(0);
    expect(s.calls.map((c) => c.verb)).toEqual(["list", "workers.list"]);
    expect(s.out()).toContain(`manager ${MID}`);
  });
  test("--json prints the raw workers", async () => {
    const s = setup();
    expect(await runWorkers([MID, "--json"], s.deps)).toBe(0);
    expect(JSON.parse(s.out())).toEqual({ workers: [w1, w2] });
  });
});

describe("workers stop|pause|resume", () => {
  test("stop one worker sends by = cli and prints the result", async () => {
    const s = setup();
    expect(await runWorkers(["stop", MID, "t-one", "--force"], s.deps)).toBe(0);
    expect(s.calls).toEqual([{ verb: "workers.control", args: { managerId: MID, taskId: "t-one", action: "stop", force: true, by: "cli" } }]);
    expect(s.out()).toBe("t-one stopped");
  });
  test("a refused result prints its reason and exits 1", async () => {
    const s = setup({ reply: () => ({ results: [{ taskId: "t-one", outcome: "refused", reason: "unsafe, use --force" }] }) });
    expect(await runWorkers(["pause", MID, "t-one"], s.deps)).toBe(1);
    expect(s.out()).toBe("t-one refused (unsafe, use --force)");
  });
  test("an error outcome prints the error name and exits 1", async () => {
    const s = setup({ reply: () => ({ results: [{ taskId: "t-one", outcome: "stopped" }, { taskId: "t-two", outcome: "error", reason: "EPERM" }] }) });
    expect(await runWorkers(["stop", MID, "--all", "--yes"], s.deps)).toBe(1);
    expect(s.out()).toBe("t-one stopped\nt-two error (EPERM)");
  });
  test("a stopping outcome prints with its reason and is not a failure (exit 0)", async () => {
    const s = setup({ reply: () => ({ results: [{ taskId: "t-one", outcome: "stopped" }, { taskId: "t-two", outcome: "stopping", reason: "via manager" }] }) });
    expect(await runWorkers(["stop", MID, "--all", "--yes"], s.deps)).toBe(0);
    expect(s.out()).toBe("t-one stopped\nt-two stopping (via manager)");
  });
  test("a host 409 exits 1 with the message", async () => {
    const s = setup({ reply: () => new HostCallError("worker is not running", 409) });
    expect(await runWorkers(["resume", MID, "t-one"], s.deps)).toBe(1);
    expect(s.err()).toContain("worker is not running");
  });
  test("host not running exits 1", async () => {
    const s = setup({ ensure: async () => { throw new HostDownError("down"); } });
    expect(await runWorkers([MID], s.deps)).toBe(1);
    expect(s.err()).toBe("host not running");
  });
  test("missing ids are usage errors", async () => {
    await expect(runWorkers(["stop"], setup().deps)).rejects.toBeInstanceOf(CliError);
    await expect(runWorkers(["stop", MID], setup().deps)).rejects.toBeInstanceOf(CliError);
    await expect(runWorkers(["pause", MID, "--all"], setup().deps)).rejects.toBeInstanceOf(CliError);
  });
});

describe("workers stop --all", () => {
  const results = { results: [{ taskId: "t-one", outcome: "stopped" }, { taskId: "t-two", outcome: "stopped" }] };
  test("--yes on a non-TTY stops every worker without asking", async () => {
    const s = setup({ reply: () => results });
    expect(await runWorkers(["stop", MID, "--all", "--yes"], s.deps)).toBe(0);
    expect(s.calls).toEqual([{ verb: "workers.control", args: { managerId: MID, all: true, action: "stop", by: "cli" } }]);
    expect(s.asked).toEqual([]);
    expect(s.out()).toBe("t-one stopped\nt-two stopped");
  });
  test("a non-TTY without --yes is refused and the host is never called", async () => {
    const s = setup();
    await expect(runWorkers(["stop", MID, "--all"], s.deps)).rejects.toThrow("--yes");
    expect(s.calls).toEqual([]);
  });
  test("a TTY lists unsafe workers and confirms; n cancels, y proceeds", async () => {
    const no = setup({ tty: true, answer: "n" });
    expect(await runWorkers(["stop", MID, "--all"], no.deps)).toBe(1);
    expect(no.err()).toContain("t-one");
    expect(no.err()).not.toContain("t-two");
    expect(no.calls.map((c) => c.verb)).toEqual(["workers.list"]);
    const yes = setup({ tty: true, answer: "y", reply: () => results });
    expect(await runWorkers(["stop", MID, "--all"], yes.deps)).toBe(0);
    expect(yes.calls.map((c) => c.verb)).toEqual(["workers.list", "workers.control"]);
  });
});

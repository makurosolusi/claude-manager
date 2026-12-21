import { describe, expect, test } from "bun:test";
import {
  DRIVE_HOST_TIMEOUT_MS, DRIVE_MAX_PER_MIN, DRIVE_MIN_GAP_MS, DRIVE_PLAN_CONFIRM_MS, DRIVE_PLAN_MAX, DRIVE_TAB_TIMEOUT_MS, DRIVE_TYPE_MAX,
  driveHostWaitMs, driveTabWaitMs, type DriveArgs, type DriveEvent, type DriveResult, type DriveStep,
} from "../src/host/drive.types.ts";
import { callTimeoutMs, HOST_CALL_TIMEOUT_MS, HOST_VERB_TIMEOUT_MS } from "../src/host/host.client.ts";
import { driveArgs, type DriveAuditLine } from "../src/host/host.drive.ts";
import { GLOBAL_FEED, Subscribers } from "../src/host/host.dispatch.ts";
import { showVerbs } from "../src/host/host.show.ts";
import { HOST_VERBS, type HostCall, type HostEvent } from "../src/host/host.types.ts";
import { driveTool } from "../src/mcp/mcp.drive.ts";
import { runDrive } from "../src/commands/drive.command.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";

// test-only values
const MGR = "mgr-drive-0001";
const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
const SNAP = { route: "/settings/voice", title: "Voice", dialogs: [], items: [{ ref: "tab:Voice", role: "tab", label: "Voice", state: "selected" }], more: 0 };

function host(o: { tabs?: number; timeoutMs?: number } = {}) {
  let t = 0;
  const sent: DriveEvent[] = [];
  const audits: DriveAuditLine[] = [];
  const v = showVerbs({
    emit: (e: HostEvent) => e.type === "drive" && sent.push(e), tabs: () => o.tabs ?? 1, nameOf: (id) => (id === MGR ? "Otter" : undefined),
    now: () => t, audit: (l) => (audits.push(l), null), timeoutMs: o.timeoutMs ?? 50,
  });
  /** Starts an op and lets the tab answer with `reply` (none = never answers). */
  const drive = async (args: Record<string, unknown>, reply?: DriveResult) => {
    const p = v["ui.drive"]({ managerId: MGR, ...args } as never);
    const ev = sent.at(-1);
    if (reply && ev) v["ui.drive.done"]({ id: ev.id, result: reply });
    return p;
  };
  return { v, sent, audits, drive, tick: (ms: number) => void (t += ms) };
}

describe("ui.drive on the host", () => {
  test("both verbs are registered host verbs", () => {
    expect(HOST_VERBS).toContain("ui.drive");
    expect(HOST_VERBS).toContain("ui.drive.done");
  });

  test("drive is an all-subscriber event: it reaches the host-wide feed, not only the manager's watchers", () => {
    const subs = new Subscribers();
    const got: HostEvent[] = [];
    subs.add(GLOBAL_FEED, (e) => got.push(e));
    subs.emit({ type: "drive", id: "d-1", by: "Otter", managerId: MGR, at: 1, args: { op: "look" } });
    expect(got.map((e) => e.type)).toEqual(["drive"]);
  });

  test("checks the op and the fields each op needs; a path is a dashboard route only", () => {
    expect(driveArgs({ op: "look" })).toEqual({ args: { op: "look" } });
    expect(driveArgs({ op: "go", path: "/settings/voice" })).toEqual({ args: { op: "go", path: "/settings/voice" } });
    expect(driveArgs({ op: "set", target: "switch:Speak", value: true })).toEqual({ args: { op: "set", target: "switch:Speak", value: true } });
    const bad: [Record<string, unknown>, string][] = [
      [{ op: "fly" }, "op must be"], [{ op: "go" }, "path must be"], [{ op: "go", path: "https://evil.example" }, "path must be"],
      [{ op: "go", path: "//evil.example" }, "path must be"], [{ op: "go", path: "settings" }, "path must be"], [{ op: "click" }, "target must be"],
      [{ op: "point", target: "a\u0000b" }, "target must be"], [{ op: "set", target: "x" }, "value must be"], [{ op: "scroll", dir: "left" }, "dir must be"],
      [{ op: "look", label: "x".repeat(121) }, "label must be"],
    ];
    for (const [a, why] of bad) expect((driveArgs(a) as { error: string }).error).toContain(why);
  });

  test("emits one drive event with the manager's name and returns the tab's answer", async () => {
    const h = host();
    const r = await h.drive({ op: "go", path: "/settings/voice", label: "opened Voice" }, { ok: true, done: "opened Voice", snapshot: SNAP, undoable: true });
    expect(r).toEqual({ ok: true, done: "opened Voice", snapshot: SNAP, undoable: true });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ type: "drive", by: "Otter", managerId: MGR, at: 0, args: { op: "go", path: "/settings/voice", label: "opened Voice" } });
    expect(h.sent[0]!.args).not.toHaveProperty("managerId");
    expect(h.audits).toEqual([{ managerId: MGR, op: "go", route: "/settings/voice", ref: "-", outcome: "ok" }]);
  });

  test("masks secrets in the snapshot labels, title, dialogs and detail", async () => {
    const h = host();
    const snap = { ...SNAP, title: `T ${SECRET}`, dialogs: [`D ${SECRET}`], items: [{ ref: "x", role: "button", label: `copy ${SECRET}` }] };
    const out = JSON.stringify(await h.drive({ op: "look" }, { ok: true, detail: SECRET, snapshot: snap }));
    expect(out).not.toContain("abcdefghijklmnop");
  });

  test("no tab, bad args and refusals are answered and audited; a tab refusal is a deny line", async () => {
    expect(await host({ tabs: 0 }).drive({ op: "look" })).toMatchObject({ ok: false, error: "no-tab" });
    const h = host();
    expect(await h.drive({ op: "click" })).toMatchObject({ ok: false, error: "bad-args" });
    expect(h.sent).toEqual([]);
    expect(await h.drive({ op: "click", target: "button:Delete all" }, { ok: false, error: "refused", snapshot: SNAP })).toMatchObject({ ok: false, error: "refused" });
    expect(h.audits.map((a) => `${a.op} ${a.route} ${a.ref} ${a.outcome}`)).toEqual(["click - - bad-args", "click /settings/voice button:Delete_all refused"]);
  });

  test("one op in flight per manager; times out when the tab never answers; a late answer is ignored", async () => {
    const h = host({ timeoutMs: 20 });
    const first = h.drive({ op: "look" });
    expect(await h.drive({ op: "look" })).toMatchObject({ ok: false, error: "busy" });
    expect(await first).toMatchObject({ ok: false, error: "timeout" });
    expect(h.v["ui.drive.done"]({ id: h.sent[0]!.id, result: { ok: true } })).toEqual({ ok: true });
    expect(h.audits.map((a) => a.outcome)).toEqual(["busy", "timeout"]);
  });

  test("non-look ops at least DRIVE_MIN_GAP_MS apart, look exempt; at most DRIVE_MAX_PER_MIN a minute; per manager", async () => {
    const h = host();
    const ok: DriveResult = { ok: true, snapshot: SNAP };
    expect(await h.drive({ op: "scroll", dir: "down" }, ok)).toMatchObject({ ok: true });
    expect(await h.drive({ op: "scroll", dir: "down" }, ok)).toMatchObject({ ok: false, error: "busy" });
    expect(await h.drive({ op: "look" }, ok)).toMatchObject({ ok: true });
    h.tick(DRIVE_MIN_GAP_MS);
    expect(await h.drive({ op: "back" }, ok)).toMatchObject({ ok: true });
    for (let i = 3; i < DRIVE_MAX_PER_MIN; i++) expect(await h.drive({ op: "look" }, ok)).toMatchObject({ ok: true });
    expect(await h.drive({ op: "look" }, ok)).toMatchObject({ ok: false, error: "busy", detail: expect.stringContaining("a minute") });
    expect(await h.drive({ op: "look", managerId: "mgr-other" }, ok)).toMatchObject({ ok: true });
    h.tick(60_000);
    expect(await h.drive({ op: "look" }, ok)).toMatchObject({ ok: true });
  });
});

describe("drive_dashboard tool and drive command", () => {
  test("the tool passes the args with the manager id and adds a next step to a refusal", async () => {
    const calls: HostCall[] = [];
    const tool = driveTool({ managerId: MGR, call: async (r) => (calls.push(r), { ok: false, error: "refused", snapshot: SNAP }) });
    expect(tool.description).toContain("look");
    expect(tool.description).toContain("owner does those himself");
    const r = await tool.handler({ op: "click", target: "button:Delete" });
    expect(calls).toEqual([{ verb: "ui.drive", args: { op: "click", target: "button:Delete", managerId: MGR } } as HostCall]);
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0]!.text)).toMatchObject({ error: "refused", next: expect.stringContaining("owner's to click") });
    const ok = driveTool({ managerId: MGR, call: async () => ({ ok: true, snapshot: SNAP }) });
    expect((await ok.handler({ op: "look" })).isError).toBeFalsy();
    const down = driveTool({ managerId: MGR, call: async () => { throw new Error("ECONNREFUSED"); } });
    expect((await down.handler({ op: "look" })).content[0]!.text).toContain("not reachable");
  });

  test("the command maps ops to args, prints the snapshot, exits 1 when not done", async () => {
    expect(commands.map((c) => c.name)).toContain("drive");
    const calls: HostCall[] = [];
    let text = "";
    const d = (res: DriveResult) => ({ call: async (r: HostCall) => (calls.push(r), res), env: { [HOST_SESSION_ENV]: MGR }, out: (t: string) => void (text += t) });
    expect(await runDrive(["set", "switch:Speak", "true"], d({ ok: true, done: "turned on Speak", snapshot: SNAP }))).toBe(0);
    expect(calls[0]).toEqual({ verb: "ui.drive", args: { op: "set", target: "switch:Speak", value: true, managerId: MGR } } as HostCall);
    expect(text).toContain("turned on Speak");
    expect(text).toContain("tab:Voice  tab  Voice  [selected]");
    text = "";
    expect(await runDrive(["go", "/settings/voice", "--json"], d({ ok: false, error: "no-tab" }))).toBe(1);
    expect(JSON.parse(text)).toEqual({ ok: false, error: "no-tab" });
    await expect(runDrive(["click"], d({ ok: true }))).rejects.toThrow("drive click takes <target>");
    await expect(runDrive(["fly", "x"], d({ ok: true }))).rejects.toThrow("an op is required");
  });

  test("the command sends type, plan steps and point --text/--row/--col, and prints each plan step", async () => {
    const calls: HostCall[] = [];
    let text = "";
    const d = (res: DriveResult) => ({ call: async (r: HostCall) => (calls.push(r), res), env: {}, out: (t: string) => void (text += t) });
    await runDrive(["type", "textbox:Name", "true"], d({ ok: true }));
    expect(calls[0]!.args).toEqual({ op: "type", target: "textbox:Name", value: "true" }); // typed text stays text
    await runDrive(["point", "costs", "--text", "this month", "--row", "Otter", "--col", "Week"], d({ ok: true }));
    expect(calls[1]!.args).toEqual({ op: "point", target: "costs", text: "this month", cell: { row: "Otter", col: "Week" } });
    const steps: DriveStep[] = [{ op: "go", path: "/notes" }, { op: "click", target: "button:Save" }];
    const res: DriveResult = { ok: false, error: "refused", steps: [{ op: "go", ok: true, done: "opened /notes" }, { op: "click", ok: false, error: "refused", detail: "x" }] };
    expect(await runDrive(["plan", JSON.stringify(steps)], d(res))).toBe(1);
    expect(calls[2]!.args).toEqual({ op: "plan", steps });
    expect(text).toContain("  1. go: opened /notes\n  2. click: not done: refused (x)");
    await expect(runDrive(["plan", "{nope"], d({ ok: true }))).rejects.toThrow("not JSON");
  });
});

describe("type, plan and precise point on the host (T-857)", () => {
  test("checks type, text, cell and plan steps", () => {
    expect(driveArgs({ op: "type", target: "textbox:Name", value: "a\nb" })).toEqual({ args: { op: "type", target: "textbox:Name", value: "a\nb" } });
    expect(driveArgs({ op: "point", target: "costs", text: " this  month ", cell: { row: "Otter", col: "Week" } }))
      .toEqual({ args: { op: "point", target: "costs", text: "this month", cell: { row: "Otter", col: "Week" } } });
    const plan = driveArgs({ op: "plan", steps: [{ op: "go", path: "/notes" }, { op: "type", target: "textbox:T", value: "x" }] });
    expect(plan).toEqual({ args: { op: "plan", steps: [{ op: "go", path: "/notes" }, { op: "type", target: "textbox:T", value: "x" }] } });
    const bad: [Record<string, unknown>, string][] = [
      [{ op: "type", target: "textbox:T", value: "x".repeat(DRIVE_TYPE_MAX + 1) }, "value must be the text"],
      [{ op: "type", target: "textbox:T", value: "a\u0000" }, "value must be the text"], [{ op: "type", target: "textbox:T", value: true }, "value must be the text"],
      [{ op: "click", target: "x", text: "y" }, "text goes with point only"], [{ op: "point", target: "x", cell: { row: "a" } }, "cell goes with point only"],
      [{ op: "plan" }, "steps must be"], [{ op: "plan", steps: Array(DRIVE_PLAN_MAX + 1).fill({ op: "look" }) }, "steps must be"],
      [{ op: "plan", steps: [{ op: "plan", steps: [] }] }, "step 1: a plan step cannot be a plan"], [{ op: "plan", steps: [{ op: "look" }, { op: "click" }] }, "step 2: target must be"],
    ];
    for (const [a, why] of bad) expect((driveArgs(a) as { error: string }).error).toContain(why);
  });

  test("type is audited as a count, never the text; a plan's audit lists its step outcomes and its steps are masked", async () => {
    const h = host();
    await h.drive({ op: "type", target: "textbox:Name", value: "my private words" }, { ok: true, done: "typed 16 characters into textbox:Name" });
    expect(h.audits[0]).toMatchObject({ op: "type", ref: "textbox:Name", outcome: "ok", note: "typed 16 chars" });
    expect(JSON.stringify(h.audits)).not.toContain("my private words");
    h.tick(DRIVE_MIN_GAP_MS);
    const r = await h.drive({ op: "plan", steps: [{ op: "look" }, { op: "click", target: "button:Go" }] },
      { ok: false, error: "refused", steps: [{ op: "look", ok: true, done: "looked" }, { op: "click", ok: false, error: "refused", detail: SECRET }] });
    expect(JSON.stringify(r)).not.toContain("abcdefghijklmnop");
    expect(h.audits[1]).toMatchObject({ op: "plan", outcome: "refused", note: "2 steps: look:ok,click:refused" });
  });

  test("a plan waits for the owner's Run: its host wait covers the confirm window and each step", () => {
    expect(driveHostWaitMs({ op: "look" })).toBe(DRIVE_HOST_TIMEOUT_MS);
    expect(driveHostWaitMs({ op: "plan", steps: [{ op: "look" }, { op: "go" }] })).toBe(2 * DRIVE_TAB_TIMEOUT_MS + DRIVE_HOST_TIMEOUT_MS - DRIVE_TAB_TIMEOUT_MS);
    expect(driveTabWaitMs({ op: "plan", steps: [{ op: "click" }] })).toBe(DRIVE_TAB_TIMEOUT_MS + DRIVE_PLAN_CONFIRM_MS);
  });

  test("a host client (CLI, MCP) waits ui.drive as long as the host does; other verbs keep their own wait", () => {
    const plan = { op: "plan", steps: [{ op: "type", target: "textbox:T", value: "x" }] } as DriveArgs;
    expect(callTimeoutMs({ verb: "ui.drive", args: plan })).toBe(driveHostWaitMs(plan));
    expect(callTimeoutMs({ verb: "ui.drive", args: { op: "look" } })).toBe(DRIVE_HOST_TIMEOUT_MS);
    expect(callTimeoutMs({ verb: "stop", args: { managerId: "x" } } as HostCall)).toBe(HOST_VERB_TIMEOUT_MS.stop!);
    expect(callTimeoutMs({ verb: "ping", args: {} } as HostCall)).toBe(HOST_CALL_TIMEOUT_MS);
  });
});

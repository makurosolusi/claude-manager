import { describe, expect, test } from "bun:test";
import { DRIVE_MAX_PER_MIN, DRIVE_MIN_GAP_MS, type DriveEvent, type DriveResult } from "../src/host/drive.types.ts";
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
      [{ op: "type" }, "op must be"], [{ op: "go" }, "path must be"], [{ op: "go", path: "https://evil.example" }, "path must be"],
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
    expect(tool.description).toContain("owner clicks those himself");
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
    await expect(runDrive(["type", "x"], d({ ok: true }))).rejects.toThrow("an op is required");
  });
});

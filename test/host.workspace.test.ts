import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { uploadsDir } from "../src/host/chat.attachments.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { orderPath } from "../src/policy/policy.orders.ts";
import { applyEvent, BYPASS_FALLBACK_NOTICE, bypassFallback } from "../src/host/manager.spawn.ts";
import { permissionModeHandlers } from "../src/host/host.model.verbs.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { useTempHome } from "./test.home.ts";

// A stand-in claude: acks set_permission_mode (unless SILENT; bypassPermissions gets Claude Code's real refusal when it is
// disabled by settings, as claude 2.1.335 answers), answers each user line with an init under CLEARED_SID (like
// the init after /clear) and echoes the line as an assistant text, then ends the turn.
const CHILD = `
  const silent = process.env.SILENT === "1";
  for await (const line of console) {
    const m = JSON.parse(line);
    if (m.request?.subtype === "set_permission_mode" && !silent && m.request.mode === "bypassPermissions") console.log(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration", error_code: "bypass_disabled" } }));
    else if (m.request?.subtype === "set_permission_mode" && !silent) console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { mode: m.request.mode } } }));
    if (m.type === "user") {
      console.log(JSON.stringify({ type: "system", subtype: "init", cwd: "/p", session_id: process.env.CLEARED_SID, model: "m", tools: [], permissionMode: "default" }));
      console.log(JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: line }] } }));
      console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid }));
    }
  }`;
const CLEARED = "99999999-8888-4777-8666-555555555555"; // test-only
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // test-only
const after = (cmd: string[], flag: string) => cmd[cmd.indexOf(flag) + 1];

describe("workspace wiring on the real registry", () => {
  const home = useTempHome();
  const regs: ManagerRegistry[] = [];
  afterEach(async () => void (await Promise.all(regs.splice(0).map((r) => r.stopAll()))));

  function setup(o: { silent?: boolean } = {}) {
    const cwd = join(home.home, "proj");
    mkdirSync(cwd, { recursive: true });
    const rec: ManagerRecord = {
      id: crypto.randomUUID(), cwd, projectKey: cwd, brainKey: cwd, agent: "manager", mode: "chat", pinned: false, status: "suspended",
      transcriptPath: null, createdAt: new Date().toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
    };
    const cmds: string[][] = [];
    const events: HostEvent[] = [];
    const reg = new ManagerRegistry({
      claudeBin: ["bun", "-e", CHILD, "--"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
      env: { PATH: process.env.PATH ?? "", SILENT: o.silent ? "1" : "0", CLEARED_SID: CLEARED }, onEvent: (e) => void events.push(e), settings: { ...MANAGERS_DEFAULTS },
      loadSnapshot: () => null, save: () => {}, state: { version: 1, managers: [rec], pins: {} }, log: () => undefined,
      findTranscript: () => "/t.jsonl", restore: async () => {}, // test-only: every session "has" a transcript, so a spawn resumes
      timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000, setPermissionModeAckMs: o.silent ? 300 : 10_000 },
      spawn: (cmd, opts) => (cmds.push(cmd), ChatProcess.spawn(cmd, opts)),
    });
    regs.push(reg);
    const verb = permissionModeHandlers(reg).permissionMode!;
    const setMode = (mode: string, confirm?: boolean) => verb({ managerId: rec.id, mode, by: "d1", ...(confirm ? { confirm } : {}) } as never, {} as never) as Promise<{ manager: ManagerRecord; applied: string; reason?: string }>;
    const modeEvents = () => events.flatMap((e) => (e.type === "ev" && (e.ev as { type?: string }).type === "mode" ? [(e.ev as { permissionMode: string }).permissionMode] : []));
    const until = async (f: () => boolean) => { for (let i = 0; i < 300 && !f(); i++) await Bun.sleep(20); };
    return { reg, rec, cmds, events, setMode, modeEvents, until };
  }

  test("permissionMode on a live child: applied live, a mode event goes to clients, and the next spawn passes the flag", async () => {
    const s = setup();
    await s.reg.resume(s.rec.id);
    const r = await s.setMode("plan");
    expect(r).toMatchObject({ applied: "live", manager: { permissionMode: "plan" } });
    expect(s.modeEvents()).toEqual(["plan"]);
    await s.reg.stop(s.rec.id);
    await s.reg.resume(s.rec.id);
    expect(after(s.cmds[1]!, "--permission-mode")).toBe("plan");
  });

  test("bypassPermissions needs a confirm; when Claude Code refuses it live, the verb is a conflict with its reason and nothing is kept", async () => {
    const s = setup();
    await s.reg.resume(s.rec.id);
    const plan = await s.setMode("plan");
    expect(plan.applied, JSON.stringify(plan)).toBe("live");
    await expect(s.setMode("bypassPermissions")).rejects.toThrow("Confirm to use it");
    // Settled first, so a failure shows what came back instead of only "resolved".
    const refused = await s.setMode("bypassPermissions", true).then((v) => v, (e: unknown) => e);
    expect(refused, JSON.stringify(refused)).toMatchObject({ reason: "conflict" });
    expect((refused as Error).message).toContain("disabled by settings");
    expect(s.reg.list()[0]!.permissionMode).toBe("plan");
    await s.reg.stop(s.rec.id);
    expect(await s.setMode("bypassPermissions", true)).toMatchObject({ applied: "next-start", manager: { permissionMode: "bypassPermissions" } }); // no child: kept
    expect(await s.setMode("bypassPermissions")).toMatchObject({ manager: { permissionMode: "bypassPermissions" } }); // already confirmed for this chat
   }, 25_000); // over the 10 s ack wait, so a missing ack fails with its reason, not the test timeout

  test("a confirmed bypass stays for the chat across restarts; a resume Claude Code starts without it falls back to default with a notice", async () => {
    const s = setup();
    await s.setMode("bypassPermissions", true);
    await s.reg.resume(s.rec.id);
    expect(after(s.cmds[0]!, "--permission-mode")).toBe("bypassPermissions");
    // The stand-in reports "default" in its init (as Claude Code does when settings disable bypass).
    await s.reg.send(s.rec.id, "hello", crypto.randomUUID());
    await s.until(() => s.reg.list()[0]!.permissionMode === "default");
    expect(s.reg.list()[0]!.permissionMode).toBe("default");
    const notices = s.events.flatMap((e) => (e.type === "ev" && (e.ev as { type?: string }).type === "notice" ? [(e.ev as { text: string }).text] : []));
    expect(notices).toEqual([BYPASS_FALLBACK_NOTICE]);
    expect(s.modeEvents()).toContain("default");
  });

  for (const [name, model, want] of [["Auto", "opus", "auto"], ["Accept edits where the model has no Auto", "claude-sonnet-4-5", "acceptEdits"]] as const) {
    test(`root: a chat with its own bypass pick starts in ${name} instead of failing`, async () => {
      const uid = spyOn(process, "getuid").mockReturnValue(0);
      try {
        const s = setup();
        Object.assign(s.rec, { model, claudeVersion: "2.1.400" });
        await s.setMode("bypassPermissions", true);
        await s.reg.resume(s.rec.id);
        expect(after(s.cmds[0]!, "--permission-mode")).toBe(want);
      } finally {
        uid.mockRestore();
      }
    });
  }

  test("bypassFallback: a chat started in another mode keeps that mode, and the notice names it", () => {
    const rec = { permissionMode: "bypassPermissions" } as ManagerRecord;
    expect(bypassFallback(rec, { type: "meta", permissionMode: "acceptEdits" } as never)).toBe("Bypass permissions can't be used on this computer, so this chat went to Accept edits.");
    expect(rec.permissionMode).toBe("acceptEdits");
  });

  test("bypassFallback: only an init that disagrees with a kept bypass counts", () => {
    const rec = { permissionMode: "bypassPermissions" } as ManagerRecord;
    expect(bypassFallback(rec, { type: "mode", permissionMode: "default" })).toBeNull(); // a live switch's own event
    expect(bypassFallback(rec, { type: "meta", permissionMode: "bypassPermissions" } as never)).toBeNull();
    expect(bypassFallback(rec, { type: "meta", permissionMode: "default" } as never)).toBe(BYPASS_FALLBACK_NOTICE);
    expect(rec.permissionMode).toBe("default");
    expect(bypassFallback({ permissionMode: "plan" } as ManagerRecord, { type: "meta", permissionMode: "default" } as never)).toBeNull();
  });

  test("no ack in time: next-start with the reason; no child: next-start; a bad mode is a 400", async () => {
    const s = setup({ silent: true });
    expect(await s.setMode("acceptEdits")).toMatchObject({ applied: "next-start", manager: { permissionMode: "acceptEdits" } }); // suspended
    await s.reg.resume(s.rec.id);
    expect(after(s.cmds[0]!, "--permission-mode")).toBe("acceptEdits");
    const r = await s.setMode("plan");
    expect(r.applied).toBe("next-start");
    expect(r.reason).toContain("no ack within 300 ms");
    expect(s.reg.list()[0]!.permissionMode).toBe("plan");
    await expect(s.setMode("yolo")).rejects.toMatchObject({ reason: "invalid" });
    await expect(permissionModeHandlers(s.reg).permissionMode!({ managerId: "nope", mode: "plan", by: "d1" } as never, {} as never)).rejects.toMatchObject({ reason: "not_found" });
  });

  test("the init after /clear moves the record to the new session and the next resume uses it", async () => {
    const s = setup();
    await s.reg.send(s.rec.id, "hello", crypto.randomUUID());
    await s.until(() => s.reg.list()[0]!.sessionId === CLEARED);
    expect(s.reg.list()[0]).toMatchObject({ id: s.rec.id, sessionId: CLEARED });
    await s.reg.stop(s.rec.id);
    await s.reg.resume(s.rec.id);
    expect(s.cmds[1]).toContain("--resume");
    expect(after(s.cmds[1]!, "--resume")).toBe(CLEARED);
  });

  test("the CLI's own mode change becomes the owner's pick, so the next spawn keeps it; bypassPermissions never does", async () => {
    const s = setup();
    const live = { turnOpen: false, activeAt: 0, agents: new Set<string>() } as never;
    const rec = s.reg.list()[0]!;
    expect(applyEvent(rec, live, { type: "mode", permissionMode: "acceptEdits" }, new Date(), { log: () => {} })).toBe(true);
    expect(rec.permissionMode).toBe("acceptEdits");
    expect(applyEvent(rec, live, { type: "mode", permissionMode: "bypassPermissions" }, new Date(), { log: () => {} })).toBe(false);
    expect(rec.permissionMode).toBe("acceptEdits");
  });

  test("a host order is written under the live Claude session, which is the id the policy hook is given after /clear", async () => {
    const s = setup();
    await s.reg.send(s.rec.id, "hello", crypto.randomUUID());
    await s.until(() => s.reg.list()[0]!.sessionId === CLEARED);
    const handlers = buildHandlers({ registry: s.reg, approvals: new Approvals({ timeoutMin: 0, audit: () => null }), subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    await handlers.send!({ managerId: s.rec.id, text: "push dan buat release", uuid: crypto.randomUUID() }, {} as never);
    expect(existsSync(orderPath(CLEARED)!)).toBe(true);
    expect(existsSync(orderPath(s.rec.id)!)).toBe(false);
  });

  test("a resumed chat has its transcript path before its first turn, so clients load its history instead of an empty chat", async () => {
    const s = setup();
    expect(s.reg.list()[0]!.transcriptPath).toBeNull();
    await s.reg.resume(s.rec.id);
    expect(s.reg.list()[0]!.transcriptPath).toBe("/t.jsonl");
  });

  test("send with imageIds puts the staged images before the text; a bad id is a 400 and spawns nothing", async () => {
    const s = setup();
    const id = crypto.randomUUID();
    mkdirSync(uploadsDir(), { recursive: true });
    writeFileSync(join(uploadsDir(), id), PNG);
    await s.reg.send(s.rec.id, "what is this?", crypto.randomUUID(), "owner", [id]);
    await s.until(() => s.events.some((e) => e.type === "ev" && (e.ev as { type?: string }).type === "message"));
    const msg = s.events.flatMap((e) => (e.type === "ev" && (e.ev as { type?: string }).type === "message" ? [(e.ev as { text: string }).text] : []))[0]!;
    expect(JSON.parse(msg).message.content).toEqual([
      { type: "text", text: "Image 1:" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } },
      { type: "text", text: "what is this?" },
    ]);
    const t = setup();
    await expect(t.reg.send(t.rec.id, "x", crypto.randomUUID(), "owner", ["../x"])).rejects.toMatchObject({ reason: "invalid" });
    expect(t.cmds).toHaveLength(0);
  });
});

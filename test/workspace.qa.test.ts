import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { useTempHome } from "./test.home.ts";

// Workspace phase 1 QA regressions (browser run on feat/workspace). Every test here FAILS ON PURPOSE until the bug is fixed.
// The web ones read the component source because focus, remounts and error branches need a DOM the suite does not have.
const web = (f: string) => readFileSync(join(import.meta.dir, "..", "src", "web", f), "utf8");
/** The live chat's page: what it knows, the conversation, and the message box with what stands over it. */
const activeChat = () => ["", ".data", ".body", ".foot"].map((part) => web(`components/workspace.active${part}.tsx`)).join("\n");
const SESSION = "11111111-2222-4333-8444-555555555555"; // test-only
const CHILD = `for await (const line of console) { const m = JSON.parse(line); if (m.type === "user") console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid })); }`;

describe("QA-1 starting a chat while the host is down", () => {
  // Repro: stop the host, open #/workspace, type a message, Enter. The page shows "Something went wrong ... claude-manager host is not
  // running (/…/host.sock): ENOENT" with a Try again button, instead of the "Claude is not running / Start Claude" card the chat view uses.
  test("NewChat recognises the host-down error (ManagersApiError.startHost) and shows HostDownCard", () => {
    expect(web("lib/workspace.new.start.ts")).toContain("startHost"); // the start helper keeps the host-down flag
    expect(web("components/workspace.new.tsx")).toContain("HostDownCard");
  });
});

describe("QA-2 manager cap on a new chat", () => {
  // Repro: leave 4 chats running (a chat keeps its slot after its reply), start a fifth: the card says
  // "manager cap reached (4). Stop or suspend one: 86f57ee4-cd67-4e46-8ac2-7189ebf9ef7a" (raw id, no button to stop one).
  test("NewChat translates the cap error with parseCap instead of printing the host text", () => {
    expect(web("components/workspace.new.tsx")).toContain("parseCap");
  });
});

describe("QA-3 signed-out / startup failure in a chat that already has messages", () => {
  // Repro: send a message whose child dies with authentication_failed before init. The host records exit.problem "signed-out"
  // (state.json), but the page shows the raw "authentication_failed" line, "Startup failed: crash", a stuck "Working..." and Stop;
  // never "Claude is not signed in". ProblemCard is gated on an EMPTY chat and CrashedStrip is hidden whenever `startup` is set.
  test("the structured startup problem is shown whether or not the chat is empty", () => {
    const src = activeChat();
    expect(src).not.toMatch(/startup && empty/);
  });

  // Fix: with a structured startup problem the ProblemCard alone speaks. No "Startup failed" health item, no stuck "Working…",
  // no "This chat is stopped" line (sending a message resumes the chat).
  test("a startup problem drops the startup-failed health item, the Working row and the stopped line", () => {
    const src = activeChat();
    expect(web("components/workspace.active.strips.tsx")).toContain('health.filter((h) => h.code !== "startup-failed")'); // the strips moved out
    expect(src).toContain("startupFailed={!!startup}");
    expect(src).toContain('running={!crashed && chat.turn === "running"}');
    expect(src).toContain('m.status === "exited" && !startup ?');
    expect(web("components/workspace.chat.tsx")).not.toContain('chat.turn === "running" && streaming');
  });
});

describe("QA-4 keyboard focus after the first message", () => {
  // Repro: Tab to the box, type, Enter on #/workspace. The first send replaces the new-chat composer by the chat composer and
  // document.activeElement becomes <body>; reaching the box again takes ~85 Tab stops (22 nav links + the whole Recents list).
  test("NewChat hands focus to the composer of the chat it just opened", () => {
    expect(web("components/workspace.new.tsx")).toContain("focusComposer");
  });
});

describe("QA-5 resuming a past plain chat from Recents", () => {
  // Repro: Show more, click an "Old chat" that was never a manager, send a message: the child is spawned with `--agent manager`
  // (ManagerRegistry.adopt always uses DEFAULT_AGENT), so the manager prompt is injected into a plain-Claude conversation.
  const home = useTempHome();
  const regs: ManagerRegistry[] = [];
  afterEach(async () => void (await Promise.all(regs.splice(0).map((r) => r.stopAll()))));

  test("adopt(resume) with agent \"claude\" starts the child without --agent", async () => {
    const cwd = join(home.home, "proj");
    mkdirSync(cwd, { recursive: true });
    const cmds: string[][] = [];
    const reg = new ManagerRegistry({
      claudeBin: ["bun", "-e", CHILD, "--"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env: { PATH: process.env.PATH ?? "" },
      onEvent: () => {}, settings: { ...MANAGERS_DEFAULTS }, loadSnapshot: () => null, save: () => {}, state: { version: 1, managers: [], pins: {} },
      log: () => undefined, findTranscript: () => "/t.jsonl", restore: async () => {}, continueProbeMs: 50,
      timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000 },
      spawn: (cmd: string[], opts: Parameters<typeof ChatProcess.spawn>[1]) => (cmds.push(cmd), ChatProcess.spawn(cmd, opts)),
    } as never);
    regs.push(reg);
    await reg.adopt({ sessionId: SESSION, cwd, mode: "resume", agent: "claude" } as never);
    expect(cmds[0]).toContain("--resume");
    expect(cmds[0]).not.toContain("--agent");
  });
});

import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { handleLifecycle } from "../src/commands/hook.lifecycle.ts";
import { REMINDERS_BLOCK_MAX_CHARS, remindersBlock } from "../src/commands/hook.reminders.ts";
import { pendingContext, VOICE_FIRST_LINE, voiceFirstLine } from "../src/commands/hook.context.ts";
import { appDir } from "../src/app.paths.ts";
import { recordSpoken, SPOKEN_LINE, TALK_LINE } from "../src/voice/voice.spoken.ts";
import { APP_MARK } from "../src/policy/policy.orders.delivered.ts";
import { TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import { configEvents } from "../src/config/config.events.ts";
import type { Config } from "../src/config/config.store.ts";
import { appendEvent, EVENT_TEXT_MAX, eventsPath, type AppEvent } from "../src/events/events.log.ts";
import { notifyDueReminders } from "../src/host/notify.ts";
import { recordGrant } from "../src/policy/policy.grant.ts";
import { addReminder } from "../src/reminders/reminder.store.ts";
import { hookEnv } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const CLI = join(resolve(import.meta.dir, ".."), "src", "cli.ts");
const SID = "11111111-2222-4333-8444-555555555555";
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-evh-proj-")));
const events = (): AppEvent[] => (existsSync(eventsPath()) ? readFileSync(eventsPath(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const manager = (cwd: string, extra: Record<string, unknown> = {}) => ({ session_id: SID, cwd, agent_type: "manager", ...extra });
const worker = (cwd: string) => ({ session_id: "w1", cwd, agent_type: "coder", agent_id: "ag1" });
const base = (over: Partial<Config> = {}): Config => ({ tiers: {} as Config["tiers"], roleModels: {}, customRoles: {}, disabledRoles: [], storePromptText: true, ...over });

describe("pending events as context", () => {
  test("a manager session hears new events once; a worker and a plain session hear nothing", async () => {
    const cwd = project();
    expect(pendingContext(manager(cwd), process.env, {})).toBe(""); // first call: cursor at the end of the log
    await appendEvent("sleep.on", null, "until tomorrow");
    expect(pendingContext(worker(cwd), process.env, {})).toBe("");
    expect(pendingContext({ session_id: "plain", cwd, agent_type: "coder" }, process.env, {})).toBe("");
    const text = pendingContext(manager(cwd), process.env, {});
    expect(text).toStartWith("App events (claude-manager):");
    expect(text).toContain("Owner sleep mode turned on until tomorrow");
    expect(pendingContext(manager(cwd), process.env, {})).toBe(""); // delivered once
  });

  test("SessionStart hands a manager the events it missed, once", async () => {
    const cwd = project();
    const start = () => handleLifecycle("session-start", manager(cwd, { source: "resume" }), {}, {});
    start(); // sets the cursor
    await appendEvent("preset.changed", null, "auto -> careful");
    expect(start()).toContain("Permission preset changed: auto -> careful");
    expect(start()).not.toContain("Permission preset changed");
  });

  test("a manager in a subdirectory hears repo-level events and sees repo-level reminders", async () => {
    const root = project();
    mkdirSync(join(root, ".git"));
    const sub = join(root, "packages", "app");
    mkdirSync(sub, { recursive: true });
    pendingContext(manager(sub), process.env, {});
    await appendEvent("grant.added", root, "coder push");
    await addReminder({ text: "repo level", due: "next-session", scope: "project", project: root }, "owner");
    expect(pendingContext(manager(sub), process.env, {})).toContain("Grant added: coder push");
    expect(remindersBlock(sub)).toContain("repo level");
  });

  test("a session that started before the log existed still hears its first event", async () => {
    const cwd = project();
    expect(existsSync(eventsPath())).toBe(false);
    expect(pendingContext(manager(cwd), process.env, {})).toBe(""); // cursor stored for the missing file
    await appendEvent("sleep.on", null, "until noon");
    expect(pendingContext(manager(cwd), process.env, {})).toContain("until noon");
  });

  test("an event for another project is not delivered", async () => {
    const cwd = project();
    pendingContext(manager(cwd), process.env, {});
    await appendEvent("grant.added", "/some/other/project", "coder push");
    expect(pendingContext(manager(cwd), process.env, {})).toBe("");
  });
});

describe("voice replies first line", () => {
  const MID = "mgr-voice-1";
  const env = { CLAUDE_MANAGER_HOST_SESSION: MID };
  const setReplies = (web: Record<string, unknown>) => {
    mkdirSync(join(appDir(), "voice"), { recursive: true });
    writeFileSync(join(appDir(), "voice", "replies.json"), JSON.stringify({ version: 1, web }));
  };

  test("the owner's own turn gets the line only while voice replies are on for that manager", () => {
    const owner = { prompt: "cek status build ya" };
    expect(voiceFirstLine(owner, env)).toBe(""); // no replies file yet
    setReplies({ [MID]: { on: true, at: Date.now(), by: "owner" } });
    expect(voiceFirstLine(owner, env)).toBe(VOICE_FIRST_LINE);
    expect(voiceFirstLine(owner, { CLAUDE_MANAGER_HOST_SESSION: "mgr-other" })).toBe(""); // another manager's mode
    expect(voiceFirstLine(owner, {})).toBe(""); // not a host child
    setReplies({});
    expect(voiceFirstLine(owner, env)).toBe(""); // switched off
  });

  test("non-owner turns never get it: Telegram, worker notifications, host turns", () => {
    setReplies({ [MID]: { on: true, at: Date.now(), by: "owner" } });
    expect(voiceFirstLine({ prompt: `${TELEGRAM_LABEL}\nhalo` }, env)).toBe("");
    expect(voiceFirstLine({ prompt: "<task-notification>worker done</task-notification>" }, env)).toBe("");
    expect(voiceFirstLine({ prompt: `${APP_MARK} reminder due` }, env)).toBe("");
    expect(voiceFirstLine({}, env)).toBe("");
  });
});

describe("hook processes", () => {
  const spawn = async (e: ReturnType<typeof hookEnv>, args: string[], input: unknown) => {
    const proc = Bun.spawn([process.execPath, CLI, "hook", ...args], { env: e.env, stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { stdout, code };
  };
  const emit = (e: ReturnType<typeof hookEnv>, text: string) => {
    const line: AppEvent = { seq: 1, at: new Date().toISOString(), kind: "sleep.on", project: null, text };
    appendFileSync(join(e.app, "events.jsonl"), `${JSON.stringify(line)}\n`);
  };

  test("prompt-context: additionalContext for the manager, nothing for a worker", async () => {
    const e = hookEnv();
    try {
      mkdirSync(e.app, { recursive: true });
      emit(e, "first"); // before the cursor exists: never replayed
      const input = { session_id: SID, cwd: e.project, agent_type: "manager", prompt: "hi" };
      expect((await spawn(e, ["prompt-context"], input)).stdout).toBe(""); // creates the cursor at EOF
      emit(e, "Owner sleep mode turned on until dawn");
      const w = await spawn(e, ["prompt-context"], { ...input, session_id: "w1", agent_type: "coder", agent_id: "ag1" });
      expect(w).toEqual({ stdout: "", code: 0 });
      const m = await spawn(e, ["prompt-context"], input);
      expect(m.code).toBe(0);
      const out = JSON.parse(m.stdout).hookSpecificOutput;
      expect(out.hookEventName).toBe("UserPromptSubmit");
      expect(out.additionalContext).toContain("until dawn");
      expect((await spawn(e, ["prompt-context"], input)).stdout).toBe(""); // nothing new: fast path
    } finally {
      e.cleanup();
    }
  }, 30_000);

  test("prompt-context: TALK_LINE once when the answer is heard (replies on, or a Telegram voice note), never for a worker", async () => {
    const e = hookEnv();
    try {
      const env = { ...e.env, CLAUDE_MANAGER_HOME: appDir(), CLAUDE_MANAGER_HOST_SESSION: "mgr-talk" };
      mkdirSync(join(appDir(), "voice"), { recursive: true });
      const replies = (on: boolean) => writeFileSync(join(appDir(), "voice", "replies.json"), JSON.stringify({ version: 1, web: { "mgr-talk": { on } } }));
      const lines = async (prompt: string, extra: Record<string, unknown> = {}) => {
        const { stdout } = await spawn({ ...e, env }, ["prompt-context"], { session_id: SID, cwd: e.project, agent_type: "manager", prompt, ...extra });
        const text: string = stdout ? JSON.parse(stdout).hookSpecificOutput.additionalContext : "";
        return [VOICE_FIRST_LINE, SPOKEN_LINE, TALK_LINE].map((l) => text.split(l).length - 1);
      };
      replies(true);
      const config = (c: object) => writeFileSync(join(appDir(), "config.json"), JSON.stringify(c));
      expect(await lines("typed words")).toEqual([0, 0, 1]); // the app itself says the first sentence
      config({ ownerLanguage: "Indonesian" });
      expect(await lines("typed words")).toEqual([0, 0, 1]);
      config({ ownerLanguage: "ja" }); // no sentence of the app in that language
      expect(await lines("typed words")).toEqual([1, 0, 1]);
      config({ ownerLanguage: "id", answerAtOnce: false });
      expect(await lines("typed words")).toEqual([1, 0, 1]);
      recordSpoken("mgr-talk", "spoken words", () => undefined);
      expect(await lines("spoken words")).toEqual([1, 1, 1]);
      writeFileSync(join(appDir(), "config.json"), "{broken");
      expect(await lines("typed words")).toEqual([1, 0, 1]); // the line stays, and so does the rest
      expect(await lines("spoken words", { session_id: "w1", agent_type: "coder", agent_id: "ag1" })).toEqual([0, 0, 0]);
      expect(await lines(`${TELEGRAM_LABEL}\nspoken words`)).toEqual([0, 1, 1]); // a Telegram voice note
      replies(false);
      expect(await lines("spoken words")).toEqual([0, 1, 0]); // dictated at the computer: he reads the answer
      expect(await lines(`${TELEGRAM_LABEL}\nspoken words`)).toEqual([0, 1, 1]);
      expect(await lines("typed words")).toEqual([0, 0, 0]);
      recordSpoken("mgr-talk", "called words", () => undefined, Date.now(), true);
      expect(await lines("called words")).toEqual([0, 1, 1]); // he called: the answer is read although replies are off
    } finally {
      e.cleanup();
    }
  }, 30_000);

  test("prompt-context delivers the first event when the log did not exist at session start", async () => {
    const e = hookEnv();
    try {
      const input = { session_id: SID, cwd: e.project, agent_type: "manager", prompt: "hi" };
      const start = Bun.spawn([process.execPath, CLI, "hook", "session-start"], { env: e.env, stdin: new Blob([JSON.stringify({ ...input, source: "startup" })]), stdout: "pipe", stderr: "pipe" });
      await start.exited;
      expect(existsSync(join(e.app, "events.jsonl"))).toBe(false);
      emit(e, "Owner sleep mode turned on until dawn");
      const m = await spawn(e, ["prompt-context"], input);
      expect(JSON.parse(m.stdout).hookSpecificOutput.additionalContext).toContain("until dawn");
    } finally {
      e.cleanup();
    }
  }, 30_000);

  test("pre-tool-use: pending events ride on an allowed manager call, not on a worker's", async () => {
    const e = hookEnv();
    try {
      const call = (extra: Record<string, unknown>) => ({ session_id: SID, cwd: e.project, tool_name: "Read", tool_input: { file_path: join(e.project, "a.ts") }, ...extra });
      const mgr = call({ agent_type: "manager" });
      emit(e, "older event"); // the log exists, so the first call sets the cursor at its end
      await spawn(e, ["pre-tool-use"], mgr);
      emit(e, "Budget level changed: ok -> warn");
      const w = await spawn(e, ["pre-tool-use"], call({ session_id: "w1", agent_type: "coder", agent_id: "ag1" }));
      expect(w.stdout).not.toContain("Budget level");
      const m = JSON.parse((await spawn(e, ["pre-tool-use"], mgr)).stdout).hookSpecificOutput;
      expect(m.hookEventName).toBe("PreToolUse");
      expect(m.additionalContext).toContain("Budget level changed: ok -> warn");
      expect((await spawn(e, ["pre-tool-use"], mgr)).stdout).not.toContain("additionalContext");
    } finally {
      e.cleanup();
    }
  }, 30_000);
});

describe("config diff", () => {
  test("sleep, preset, cells and budget changes become events; no change, none", () => {
    const sleep = { since: "2026-01-01T00:00:00Z", until: "2026-01-01T08:00:00Z", projectDir: "/p", maxContinues: 3 };
    const policy = { enabled: true, protect: "manager" as const, scope: "user" as const, overrides: {} };
    const a = base({ policy });
    const b = base({
      policy: { ...policy, sleep, presets: { active: { id: "careful" }, custom: [] }, overrides: { coder: { push: "deny" as const } } },
      smart: { budget: { enabled: true, dailyUsd: 30, perManager: {} } },
    });
    expect(configEvents(a, b).map((e) => e.kind)).toEqual(["sleep.on", "preset.changed", "cells.changed", "budget.level"]);
    expect(configEvents(b, a).map((e) => e.kind)).toContain("sleep.off");
    expect(configEvents(a, a)).toEqual([]);
    expect(configEvents(a, b).find((e) => e.kind === "cells.changed")!.detail).toBe("coder.push unset->deny");
  });

  test("applyConfig appends the events, each within the text cap", async () => {
    await applyConfig((c) => ({ ...c, smart: { budget: { enabled: true, dailyUsd: 42, perManager: {} } } }));
    const ev = events();
    expect(ev.map((x) => x.kind)).toEqual(["budget.level"]);
    expect(ev[0]!.text).toContain("daily");
    await applyConfig((c) => c, { skipUnchanged: true });
    expect(events()).toHaveLength(1);
  });

  test("an event text never passes the cap", async () => {
    const ev = await appendEvent("cells.changed", null, "x".repeat(2000));
    expect(ev.text.length).toBeLessThanOrEqual(EVENT_TEXT_MAX);
  });
});

describe("grant event", () => {
  test("recordGrant appends grant.added for the project next to the decision", async () => {
    const reply = recordGrant({ project: "/p/demo", managerId: "m1" }, { worker: "coder", caps: ["push"], ttlMin: 30, overlayIds: ["o1"], reason: "release the tagged build", riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" } }, "Granted.");
    expect(reply).toContain("Recorded for the owner");
    await Bun.sleep(100); // the append is fire and forget
    const ev = events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "grant.added", project: resolve("/p/demo") }); // Windows: on the current drive
    expect(ev[0]!.text).toBe("Grant added: coder push for 30m");
  });
});

describe("due reminders", () => {
  test("a sweep notifies once per reminder (kind reminder), then never again", async () => {
    const cwd = project();
    const past = new Date(Date.now() - 60_000).toISOString();
    await addReminder({ text: "ship the release", due: past, scope: "project", project: cwd }, "owner");
    const out = join(ctx.home, "notified.txt");
    const cmd = ["sh", "-c", `echo "$CM_EVENT $CM_TITLE" >> '${out}'`];
    const logs: string[] = [];
    expect(await notifyDueReminders(cmd, (l) => logs.push(l))).toHaveLength(1);
    expect(await notifyDueReminders(cmd, (l) => logs.push(l))).toHaveLength(0);
    expect(readFileSync(out, "utf8").trim().split("\n")).toEqual(["reminder r1 ship the release"]);
    expect(events().map((x) => x.kind)).toEqual(["reminder.due"]);
    expect(logs).toEqual([]);
  });

  test("a failing notify command is logged with context and does not throw", async () => {
    await addReminder({ text: "x", due: new Date(Date.now() - 1000).toISOString(), scope: "global" }, "owner");
    const logs: string[] = [];
    expect(await notifyDueReminders(["sh", "-c", "exit 3"], (l) => logs.push(l))).toHaveLength(1);
    expect(logs[0]).toContain("notify reminder r1: notify command exited with code 3");
  });
});

describe("SessionStart reminders block", () => {
  test("a manager gets at most 5 reminders, within the cap, with a +N more line; a worker gets none", async () => {
    const cwd = project();
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    for (let i = 0; i < 7; i++) await addReminder({ text: `task number ${i}`, due: future, scope: "project", project: cwd }, "owner");
    await addReminder({ text: "other project", due: future, scope: "project", project: "/elsewhere" }, "owner");
    await addReminder({ text: "everywhere", due: "next-session", scope: "global" }, "manager:m1");
    const out = JSON.parse(handleLifecycle("session-start", manager(cwd, { source: "startup" }), {}, {})).hookSpecificOutput.additionalContext as string;
    const block = out.slice(out.indexOf("Reminders:")).split("\n\n")[0]!; // the blocks after it (the feature map) are not the reminders
    expect(block).toMatch(/r1 \(due \w{3} \d\d:\d\d\) task number 0/);
    expect(block.split("\n").filter((l) => /^r\d+ /.test(l))).toHaveLength(5);
    expect(block).toContain("+3 more: claude-manager remind list");
    expect(block).not.toContain("other project");
    expect(block.length).toBeLessThanOrEqual(REMINDERS_BLOCK_MAX_CHARS);
    expect(remindersBlock("/nothing")).toContain("r9 (due next session) everywhere");
    expect(handleLifecycle("session-start", worker(cwd), {}, {})).not.toContain("Reminders:");
  });

  test("long reminders still keep the block under 800 characters", async () => {
    const cwd = project();
    for (let i = 0; i < 5; i++) await addReminder({ text: "w".repeat(280), due: "next-session", scope: "project", project: cwd }, "owner");
    const block = remindersBlock(cwd);
    expect(block.length).toBeLessThanOrEqual(REMINDERS_BLOCK_MAX_CHARS);
    expect(block).toContain("more: claude-manager remind list");
  });
});

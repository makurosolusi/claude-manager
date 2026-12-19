import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { managersSettings } from "../src/config/config.managers.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { addSoundFile, listSounds, resolveSound, saveSound, soundsDir } from "../src/sounds/sounds.catalog.ts";
import { defaultConfirmSound } from "../src/sounds/sounds.default.ts";
import { decideSound } from "../src/sounds/sounds.decide.ts";
import { runSoundHook } from "../src/sounds/sounds.hook.ts";
import { playerArgv } from "../src/sounds/sounds.play.ts";
import { soundSettingsOf } from "../src/sounds/sounds.config.ts";
import { previewSound } from "../src/sounds/sounds.preview.ts";
import { SOUND_EVENTS, SOUND_KEYS } from "../src/sounds/sounds.types.ts";
import { makeSnapshot } from "./hook.fixture.ts";
import { soundsFixture } from "./sounds.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const fx = () => soundsFixture(ctx);
const SESSION = "sess-main-1";
const beat = (agent: string, ev: "start" | "tool" | "stop", ageMs = 1000) =>
  writeBeat(SESSION, agent, { v: 1, ts: Date.now() - ageMs, ev, type: "coder" });

describe("event decision", () => {
  test("a permission prompt is confirm; other notifications are none", () => {
    expect(decideSound("confirm", { notification_type: "permission_prompt" })).toBe("confirm");
    expect(decideSound("confirm", {})).toBe("confirm");
    expect(decideSound("confirm", { notification_type: "idle_prompt" })).toBeNull();
  });

  test("a stop with no worker is all_done; a running worker makes it turn_end", () => {
    expect(decideSound("stop", { session_id: SESSION }, {})).toBe("all_done");
    beat("w1", "tool");
    expect(decideSound("stop", { session_id: SESSION }, {})).toBe("turn_end");
    beat("w1", "stop");
    expect(decideSound("stop", { session_id: SESSION }, {})).toBe("all_done");
  });

  test("a worker that stalled or ended no longer holds all_done back", () => {
    beat("w1", "tool", 10 * 60_000); // quiet past the stall window
    expect(decideSound("stop", { session_id: SESSION }, {})).toBe("all_done");
  });

  test("the host manager id keys the ledger, like the heartbeat hooks", () => {
    writeBeat("mgr-9", "w1", { v: 1, ts: Date.now(), ev: "start", type: "coder" });
    expect(decideSound("stop", { session_id: SESSION }, { CLAUDE_MANAGER_HOST_SESSION: "mgr-9" })).toBe("turn_end");
  });

  test("unknown session is turn_end, never all_done", () => {
    expect(decideSound("stop", {}, {})).toBe("turn_end");
    expect(decideSound("stop", { session_id: "../evil" }, {})).toBe("turn_end");
  });

  test("a subagent's own stop plays nothing", () => {
    expect(decideSound("stop", { session_id: SESSION, agent_id: "abc123" }, {})).toBeNull();
  });
});

describe("sound ids and files", () => {
  test("system sounds resolve by name; missing, malformed and traversal ids do not", () => {
    const { systemDir } = fx();
    expect(resolveSound("system:Glass", { systemDir })).toBe(join(systemDir, "Glass.aiff"));
    expect(resolveSound("system:Nope", { systemDir })).toBeNull();
    expect(resolveSound("system:../etc/passwd", { systemDir })).toBeNull();
    expect(resolveSound("custom:../config.json", { systemDir })).toBeNull();
    expect(resolveSound("glass", { systemDir })).toBeNull();
  });

  test("custom sounds: add copies the file, lists it, resolves it; a missing file is null", () => {
    const { systemDir } = fx();
    const src = join(ctx.home, "ding.mp3");
    writeFileSync(src, "mp3-bytes");
    const id = addSoundFile(src);
    expect(id).toBe("custom:ding.mp3");
    expect(readFileSync(join(soundsDir(), "ding.mp3"), "utf8")).toBe("mp3-bytes");
    expect(listSounds({ systemDir }).map((s) => s.id)).toEqual(["system:Basso", "system:Glass", "custom:ding.mp3"]);
    expect(resolveSound(id, { systemDir })).toBe(join(soundsDir(), "ding.mp3"));
    expect(resolveSound("custom:gone.mp3", { systemDir })).toBeNull();
  });

  test("adding the same name with other bytes gets a new id; the same bytes reuse the old one", () => {
    expect(saveSound("a.wav", Buffer.from("one"))).toBe("custom:a.wav");
    expect(saveSound("a.wav", Buffer.from("one"))).toBe("custom:a.wav");
    expect(saveSound("a.wav", Buffer.from("two"))).toBe("custom:a-2.wav");
  });

  test("bad extension, empty and oversize files are refused with the name", () => {
    expect(() => saveSound("notes.txt", Buffer.from("x"))).toThrow(/notes\.txt.*use \.mp3/);
    expect(() => saveSound("a.mp3", Buffer.alloc(0))).toThrow(/empty/);
    expect(() => saveSound("big.mp3", Buffer.alloc(5 * 1024 * 1024 + 1))).toThrow(/over 5 MB/);
    expect(() => addSoundFile(join(ctx.home, "missing.mp3"))).toThrow(/cannot read/);
    expect(existsSync(join(soundsDir(), "big.mp3"))).toBe(false);
  });

  test("Unicode letters stay in the name, and a long name is cut before its extension, not through it", () => {
    expect(saveSound("bunyi \u00e9\u3042.mp3", Buffer.from("x"))).toBe("custom:bunyi \u00e9\u3042.mp3");
    const id = saveSound(`${"a".repeat(300)}.wav`, Buffer.from("x"));
    expect(id.endsWith(".wav")).toBe(true);
    expect(id.length).toBeLessThanOrEqual("custom:".length + 100);
  });

  test("a file made a moment ago is never replaced: the writer fails closed and takes the next name", () => {
    mkdirSync(soundsDir(), { recursive: true });
    writeFileSync(join(soundsDir(), "x.mp3"), "theirs");
    expect(saveSound("x.mp3", Buffer.from("mine"))).toBe("custom:x-2.mp3");
    expect(readFileSync(join(soundsDir(), "x.mp3"), "utf8")).toBe("theirs");
  });

  test("a path in the name is cut to its base name", () => {
    expect(saveSound("../../evil.mp3", Buffer.from("x"))).toBe("custom:evil.mp3");
  });
});

describe("config keys", () => {
  test("confirm follows the machine's default, the others are off, volume 0.7; valid ids and volume pass; bad ones fall back with a warning", () => {
    expect(managersSettings({}).settings).toMatchObject({ soundConfirm: defaultConfirmSound(), soundTurnEnd: null, soundAllDone: null, soundVolume: 0.7 });
    const ok = managersSettings({ soundConfirm: "system:Glass", soundVolume: 0 } as never);
    expect(ok.settings).toMatchObject({ soundConfirm: "system:Glass", soundVolume: 0 });
    const bad = managersSettings({ soundTurnEnd: "/etc/passwd", soundAllDone: 3, soundVolume: 2 } as never);
    expect(bad.settings).toMatchObject({ soundTurnEnd: null, soundAllDone: null, soundVolume: 0.7 });
    expect(bad.warnings.map((w) => w.split(":")[0]).sort()).toEqual(["soundAllDone", "soundTurnEnd", "soundVolume"]);
  });

  test("message: on with the machine's default sound, stored as soundMessage, off with null, a bad id warns", () => {
    expect(SOUND_EVENTS).toContain("message");
    expect(SOUND_KEYS.message).toBe("soundMessage");
    expect(managersSettings({}).settings.soundMessage).toBe(defaultConfirmSound());
    expect(soundSettingsOf({ soundMessage: "system:Basso" }).events.message).toBe("system:Basso");
    expect(soundSettingsOf({ soundMessage: null }).events.message).toBeNull();
    const bad = managersSettings({ soundMessage: "../x" } as never);
    expect(bad.settings.soundMessage).toBe(defaultConfirmSound());
    expect(bad.warnings.map((w) => w.split(":")[0])).toEqual(["soundMessage"]);
  });

  test("browser_open: on by default with the machine's sound, stored as soundBrowserOpen, off with null, a bad id warns", () => {
    expect(SOUND_EVENTS).toContain("browser_open");
    expect(SOUND_KEYS.browser_open).toBe("soundBrowserOpen");
    expect(managersSettings({}).settings.soundBrowserOpen).toBe(defaultConfirmSound());
    expect(soundSettingsOf({ soundBrowserOpen: "system:Basso" }).events.browser_open).toBe("system:Basso");
    expect(soundSettingsOf({ soundBrowserOpen: null }).events.browser_open).toBeNull();
    const bad = managersSettings({ soundBrowserOpen: "../x" } as never);
    expect(bad.settings.soundBrowserOpen).toBe(defaultConfirmSound());
    expect(bad.warnings.map((w) => w.split(":")[0])).toEqual(["soundBrowserOpen"]);
  });

  test("the host plays the message sound through the preview path; off, it refuses", async () => {
    const f = fx();
    f.config({ soundMessage: "system:Basso", soundVolume: 0.4 });
    expect(await previewSound({ event: "message" }, { systemDir: f.systemDir, play: f.play })).toEqual({ id: "system:Basso" });
    expect(f.played).toEqual([{ file: join(f.systemDir, "Basso.aiff"), volume: 0.4 }]);
    f.config({ soundMessage: null });
    await expect(previewSound({ event: "message" }, { systemDir: f.systemDir, play: f.play })).rejects.toThrow("message has no sound (off)");
    expect(f.played).toHaveLength(1);
  });
});

describe("player argv", () => {
  const which = (have: string[]) => (p: string) => (have.includes(p) ? `/usr/bin/${p}` : null);
  test("macOS uses afplay -v", () => {
    expect(playerArgv("/s/Glass.aiff", 0.7, { platform: "darwin" })).toEqual(["afplay", "-v", "0.70", "/s/Glass.aiff"]);
  });
  test("Windows runs PowerShell with WPF MediaPlayer, hidden; the path is never pasted into the script", () => {
    const argv = playerArgv("C:\\Users\\o'brien #1 100%\\\u201cfun\u201d.mp3", 0.5, { platform: "win32" })!;
    expect(argv.slice(0, 5)).toEqual(["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden"]);
    const script = argv.at(-1)!;
    expect(script).toContain("System.Windows.Media.MediaPlayer");
    expect(script).toContain("$p.Volume = 0.50");
    expect(script).toContain("$env:CLAUDE_MANAGER_SOUND_FILE");
    expect(script).toContain("Replace('#', '%23')");
    expect(script).not.toContain("brien");
  });
  test("Linux takes the first player that reads the format", () => {
    const o = (have: string[]) => ({ platform: "linux" as const, which: which(have) });
    expect(playerArgv("/s/a.wav", 0.5, o(["paplay", "ffplay"]))).toEqual(["paplay", "--volume=32768", "/s/a.wav"]);
    expect(playerArgv("/s/a.wav", 0.5, o(["pw-play"]))).toEqual(["pw-play", "--volume=0.50", "/s/a.wav"]);
    expect(playerArgv("/s/a.wav", 0.5, o(["aplay"]))).toEqual(["aplay", "-q", "/s/a.wav"]);
    expect(playerArgv("/s/a.mp3", 0.5, o(["paplay", "aplay", "ffplay"]))).toEqual(["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet", "-volume", "50", "/s/a.mp3"]);
    expect(playerArgv("/s/a.mp3", 0.5, o(["paplay", "aplay"]))).toBeNull();
    expect(playerArgv("/s/a.wav", 0.5, o([]))).toBeNull();
  });
});

describe("hook sound", () => {
  test("plays the configured sound for a confirmation, at the saved volume", async () => {
    const f = fx();
    f.config({ soundConfirm: "system:Glass", soundVolume: 0.4 });
    expect(await runSoundHook(["confirm"], f.hookDeps({ hook_event_name: "Notification", notification_type: "permission_prompt" }))).toBe(0);
    expect(f.played).toEqual([{ file: join(f.systemDir, "Glass.aiff"), volume: 0.4 }]);
  });

  test("stop plays all_done instead of turn_end when no worker runs, turn_end when one does", async () => {
    const f = fx();
    f.config({ soundTurnEnd: "system:Basso", soundAllDone: "system:Glass" });
    const stop = { hook_event_name: "Stop", session_id: SESSION };
    await runSoundHook(["stop"], f.hookDeps(stop, { env: {} }));
    beat("w1", "tool");
    await runSoundHook(["stop"], f.hookDeps(stop, { env: {} }));
    expect(f.played.map((p) => p.file.split("/").pop())).toEqual(["Glass.aiff", "Basso.aiff"]);
  });

  test("by default a failure goes to logs/hook-sound.log, not stdout", async () => {
    const f = fx();
    f.config({ soundConfirm: "custom:gone.mp3" });
    const { warn: _w, ...deps } = f.hookDeps({});
    expect(await runSoundHook(["confirm"], deps)).toBe(0);
    expect(readFileSync(join(ctx.app, "logs", "hook-sound.log"), "utf8")).toMatch(/^\S+ claude-manager hook sound: .*gone\.mp3/);
  });

  test("a PermissionRequest call (no notification_type) is a confirmation", async () => {
    const f = fx();
    f.config({ soundConfirm: "system:Glass" });
    await runSoundHook(["confirm"], f.hookDeps({ hook_event_name: "PermissionRequest", tool_name: "Bash" }));
    expect(f.played).toHaveLength(1);
  });

  test("with no all_done sound, the turn that would play it plays the turn_end sound; with one, it wins", async () => {
    const f = fx();
    f.config({ soundTurnEnd: "system:Basso" });
    const stop = { hook_event_name: "Stop", session_id: SESSION };
    await runSoundHook(["stop"], f.hookDeps(stop, { env: {} }));
    expect(f.played.map((p) => p.file.split("/").pop())).toEqual(["Basso.aiff"]);
    f.config({ soundTurnEnd: "system:Basso", soundAllDone: "system:Glass" });
    await runSoundHook(["stop"], f.hookDeps(stop, { env: {} }));
    expect(f.played.at(-1)!.file.split("/").pop()).toBe("Glass.aiff");
  });

  test("no confirmation sound while owner sleep mode is on; it plays again once sleep ends", async () => {
    const f = fx();
    f.config({ soundConfirm: "system:Glass" });
    const row = { read: "allow", edit: "allow", test: "allow", git: "ask", shell: "default", web: "ask", agents: "allow", mcp: "default", push: "ask" };
    const sleep = (untilMs: number) => ({ since: "2026-11-28T01:00:00.000Z", until: new Date(Date.now() + untilMs).toISOString(), projectDir: realpathSync(ctx.home), maxContinues: 3, mainRow: row });
    const input = { hook_event_name: "PermissionRequest", tool_name: "Bash", cwd: ctx.home };
    writeFileSync(join(ctx.app, "policy.compiled.json"), JSON.stringify({ ...makeSnapshot(), sleep: sleep(3_600_000) }));
    await runSoundHook(["confirm"], f.hookDeps(input, { env: {} }));
    expect(f.played).toEqual([]);
    writeFileSync(join(ctx.app, "policy.compiled.json"), JSON.stringify({ ...makeSnapshot(), sleep: sleep(-60_000) }));
    await runSoundHook(["confirm"], f.hookDeps(input, { env: {} }));
    expect(f.played).toHaveLength(1);
  });

  test("an event that is off, or a subagent stop, plays nothing", async () => {
    const f = fx();
    f.config({ soundConfirm: null, soundAllDone: "system:Glass" });
    await runSoundHook(["confirm"], f.hookDeps({ notification_type: "permission_prompt" })); // confirm is off
    await runSoundHook(["stop"], f.hookDeps({ session_id: SESSION, agent_id: "w9" }, { env: {} }));
    expect(f.played).toEqual([]);
  });

  test("it never fails Claude: no config, a missing sound file, bad stdin and bad args all return 0 with no output", async () => {
    const f = fx();
    const lines: string[] = [];
    const warn = (l: string) => void lines.push(l);
    expect(await runSoundHook(["confirm"], f.hookDeps({}, { warn }))).toBe(0); // no config.json
    f.played.length = 0; // the desktop default may have played; the checks below are about failures
    f.config({ soundConfirm: "custom:gone.mp3" });
    expect(await runSoundHook(["confirm"], f.hookDeps({}, { warn }))).toBe(0);
    expect(lines.at(-1)).toContain('"custom:gone.mp3" for confirm is not available');
    expect(await runSoundHook(["confirm"], f.hookDeps({}, { warn, stdin: async () => "not json {" }))).toBe(0);
    expect(lines.at(-1)).not.toContain("not json"); // the input is never quoted
    expect(await runSoundHook(["nonsense"], f.hookDeps({}, { warn }))).toBe(0);
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(join(ctx.app, "config.json"), "{broken");
    expect(await runSoundHook(["confirm"], f.hookDeps({}, { warn }))).toBe(0);
    expect(f.played).toEqual([]);
  });

  test("with every hook sound off the hook stops at once, even when the host's message sound is on", async () => {
    const f = fx();
    const lines: string[] = [];
    f.config({ soundConfirm: null, soundMessage: "system:Glass" });
    // Bad stdin is never even read as JSON: the early return comes first, so nothing is warned or played.
    expect(await runSoundHook(["confirm"], f.hookDeps({}, { warn: (l) => void lines.push(l), stdin: async () => "not json {" }))).toBe(0);
    expect(lines).toEqual([]);
    expect(f.played).toEqual([]);
  });
});

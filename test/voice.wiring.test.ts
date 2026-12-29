import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readRole, roleFile } from "../src/nodes/nodes.role.ts";
import { Subscribers } from "../src/host/host.dispatch.ts";
import type { hostSubscribe } from "../src/host/host.client.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS } from "../src/host/host.types.ts";
import { speakPickOf, startVoiceFor, VOICE_NOTICE_CODE, type StartVoiceFor } from "../src/host/host.voice.ts";
import type { Config } from "../src/config/config.store.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import type { VoiceDeps, VoiceHost } from "../src/voice/voice.host.ts";
import { useTempHome } from "./test.home.ts";

// T-696 step C: the host wiring of the manager voice. The engine, TTS and Telegram are fakes; nothing is spoken or sent.

useTempHome();

const mgr = (id: string, over: Partial<ManagerRecord> = {}) => ({ id, name: "", cwd: `/p/${id}`, mode: "chat", ...over }) as ManagerRecord;
const fakeHost = {} as VoiceHost;

function rig(over: Partial<StartVoiceFor> = {}) {
  const r = { deps: null as VoiceDeps | null, notices: [] as [string, string][], withdrawn: [] as string[], logs: [] as string[], clips: [] as unknown[], asleep: false };
  const host = startVoiceFor({
    list: () => [mgr("m-1", { name: "Alpha" }), mgr("m-2"), mgr("t-1", { mode: "terminal" })],
    telegram: () => undefined,
    sleeping: () => r.asleep,
    claudeBin: "claude",
    notice: (c, m) => void r.notices.push([c, m]),
    withdraw: (c) => void r.withdrawn.push(c),
    toBrowser: (c) => void r.clips.push(c),
    log: (l) => void r.logs.push(l),
    start: (d) => ((r.deps = d), fakeHost),
    ...over,
  });
  return { r, host };
}

describe("startVoiceFor", () => {
  test("the speakers get a model and voice pick (T-779); an explicit choice is trusted when the list can't be read", async () => {
    expect(typeof rig().r.deps?.speech?.pick).toBe("function");
    const c = { speech: { models: { speak: { openai: "tts-1" } }, voices: { openai: "nova" } } } as unknown as Config;
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await speakPickOf(c, "openai", "en", "k".repeat(24), undefined, { fetch: down, base: { openai: "http://127.0.0.1:9" } })).toEqual({ model: "tts-1", voice: "nova", price: null });
    expect(await speakPickOf({} as Config, "openrouter", "id", "k".repeat(24), undefined, { fetch: down, base: { openrouter: "http://127.0.0.1:9" } })).toBeNull();
  });

  test("a while after the start the files that the last 30 days used are fetched; off, unused or unreadable fetches nothing", async () => {
    const run = async (rows: () => Promise<UsageRow[]>, env = "on", keys: Record<string, string> = {}) => {
      process.env.CM_LOCAL_SPEECH = env;
      const started: string[] = [];
      let since = 0;
      const files: LocalFiles = { here: () => false, fetch: (role, lang) => void started.push(`${role} ${lang}`), state: () => ({ state: "missing", done: 0, total: 1 }) };
      // A vault of the test's own: the machine's keychain is never read.
      const { r } = rig({ vault: async (name) => keys[name] ?? null, soon: { afterMs: 5, files, rows: (at) => ((since = at), rows()) } });
      expect(started).toEqual([]);
      await Bun.sleep(30);
      process.env.CM_LOCAL_SPEECH = "off";
      return { started, days: Math.round((Date.now() - since) / 86_400_000), logs: r.logs.join() };
    };
    const used = (role: "listen" | "speak", more: Partial<UsageRow> = {}): UsageRow => ({ at: new Date().toISOString(), id: "openrouter", role, ok: true, usd: 0, ...more });
    expect(await run(async () => [used("listen"), used("speak")])).toMatchObject({ started: ["listen id", "listen en", "speak id"], days: 30 });
    expect((await run(async () => [used("listen", { try: true })])).started).toEqual([]);
    expect((await run(async () => [used("listen")], "off")).started).toEqual([]);
    expect((await run(async () => { throw new Error("ledger broken"); })).logs).toContain("ledger broken");
    // Case 8: a service with a key goes first, so this computer's files are not asked for.
    expect((await run(async () => [used("listen"), used("speak")], "on", { "speech-key-openrouter": "o".repeat(24) })).started).toEqual([]);
  });

  test("the wait for the voice files does not keep the process alive", async () => {
    const child = Bun.spawn([process.execPath, "-e", `const { startVoiceFor } = await import(${JSON.stringify(import.meta.resolve("../src/host/host.voice.ts"))}); startVoiceFor({ list: () => [], telegram: () => undefined, log: () => {}, start: () => ({}) });`], { stdout: "ignore", stderr: "pipe", env: { ...process.env, NODE_ENV: "test", CM_LOCAL_SPEECH: "off" } });
    const slow = setTimeout(() => child.kill(), 4_000);
    expect([await child.exited, await new Response(child.stderr).text()]).toEqual([0, ""]);
    clearTimeout(slow);
  });

  test("starts the engine on a normal machine", () => {
    const { r, host } = rig();
    expect(host).toBe(fakeHost);
    expect(r.deps?.settings().enabled).toBe(true);
    expect(r.deps?.volume()).toBeGreaterThan(0);
    expect(typeof r.deps?.model).toBe("string");
  });

  test("a node machine runs the voice too (the owner sits at whichever machine he uses)", () => {
    mkdirSync(dirname(roleFile()), { recursive: true });
    writeFileSync(roleFile(), JSON.stringify({ role: "node", nodeName: "office", principals: [] }));
    expect(readRole()?.role).toBe("node");
    const { r, host } = rig();
    expect(host).toBe(fakeHost);
    expect(r.deps).not.toBeNull();
  });

  test("a failing start is logged and the verbs still answer, saying why", async () => {
    const { r, host } = rig({ start: () => { throw new Error("boom"); } });
    expect(r.logs.join("\n")).toContain("voice: not started");
    expect(r.logs.join("\n")).toContain("boom");
    const s = await host.handlers["voice.status"]();
    expect(s.running).toBe(false);
    expect(s.reason).toContain("boom");
    expect((await host.handlers["voice.test"]({})).ok).toBe(false);
    expect((await host.handlers["voice.preview"]({ voice: "F1" })).ok).toBe(false);
  });

  test("the token comes from the injected reader and is not logged", async () => {
    const { r } = rig({ token: async () => "sekret-token-value" });
    expect(await r.deps?.token()).toBe("sekret-token-value");
    r.deps?.log("hello");
    expect(r.logs.join("\n")).not.toContain("sekret-token-value");
  });

  test("quiet follows sleep mode", () => {
    const { r } = rig();
    expect(r.deps?.quiet()).toBe(false);
    r.asleep = true;
    expect(r.deps?.quiet()).toBe(true);
  });

  test("names and chat lookup come from the registry", () => {
    const { r } = rig();
    expect(r.deps?.nameOf("m-1")).toBe("Alpha");
    expect(r.deps?.nameOf("m-2")).toBe("m-2");
    expect(r.deps?.nameOf(null)).toBe("manager");
    expect(r.deps?.isChat("m-1")).toBe(true);
    expect(r.deps?.isChat("t-1")).toBe(false);
    expect(r.deps?.isChat("nope")).toBe(false);
  });

  test("notices use one host code; withdraw takes it back", () => {
    const { r } = rig();
    r.deps?.notice("down");
    r.deps?.withdraw();
    expect(r.notices).toEqual([[VOICE_NOTICE_CODE, "down"]]);
    expect(r.withdrawn).toEqual([VOICE_NOTICE_CODE]);
  });

  test("telegram is late-bound, for presence and spoken notes: null until it exists, then the owner's last message", () => {
    let tg: VoiceDeps["telegram"] | undefined;
    const { r } = rig({ telegram: () => tg });
    expect(r.deps?.telegram.ownerActiveAt()).toBeNull();
    tg = { ownerActiveAt: () => 42 };
    expect(r.deps?.telegram.ownerActiveAt()).toBe(42);
    expect(Object.keys(r.deps!.telegram)).toEqual(["ownerActiveAt", "speakNote"]);
  });
});

describe("the voice verbs and the browser event", () => {
  test("voice verbs are registered and voice.status is shutdown-safe", () => {
    for (const v of ["voice.status", "voice.test", "voice.seen", "voice.clip"] as const) expect(HOST_VERBS).toContain(v);
    expect(SHUTDOWN_SAFE_VERBS.has("voice.status")).toBe(true);
    expect(SHUTDOWN_SAFE_VERBS.has("voice.test")).toBe(false);
  });

  test("the hub sends a voice frame once to one hello'd tab, also from several manager feeds, and not to a tab before hello", () => {
    const emitters: ((e: HostEvent) => void)[] = [];
    const sent = (ws: { frames: string[] }) => ws.frames.map((f) => JSON.parse(f));
    const tab = (hello: boolean) => {
      const frames: string[] = [];
      return { frames, data: { deviceId: null, hello, subs: new Set<string>(), helloTimer: null }, readyState: 1, send: (f: string) => frames.push(f), getBufferedAmount: () => 0, close: () => {} };
    };
    const [a, b, early] = [tab(true), tab(true), tab(false)];
    const feeds = createFeeds({
      subscribe: ((_id: string, onEvent: (e: HostEvent) => void) => (emitters.push(onEvent), () => {})) as typeof hostSubscribe,
      voiceTo: () => [a, b, early] as unknown as Ws[],
    });
    feeds.watchVoice(a as unknown as Ws);
    feeds.watchVoice(b as unknown as Ws);
    feeds.join("m-1", a as unknown as Ws); // b watches no manager at all
    feeds.join("m-2", a as unknown as Ws);
    const clip: HostEvent = { type: "voice", id: "c1", text: "Halo.", at: 9 };
    for (const emit of emitters) emit(clip);
    expect(sent(a)).toEqual([clip]);
    expect(sent(b)).toEqual([]); // one page reads it aloud
    expect(early.frames).toEqual([]);
    feeds.stop();
  });

  test("without voiceTo (a read-only dashboard) no tab gets a voice frame", () => {
    let emit: ((e: HostEvent) => void) | undefined;
    const frames: string[] = [];
    const ws = { data: { deviceId: null, hello: true, subs: new Set<string>(), helloTimer: null }, readyState: 1, send: (f: string) => frames.push(f), getBufferedAmount: () => 0, close: () => {} };
    const feeds = createFeeds({ subscribe: ((_id: string, onEvent: (e: HostEvent) => void) => ((emit = onEvent), () => {})) as typeof hostSubscribe });
    feeds.join("m-1", ws as unknown as Ws);
    emit!({ type: "voice", id: "c2", text: "x", at: 1 });
    expect(frames).toEqual([]);
    feeds.stop();
  });

  test("a voice event reaches every subscriber, whatever manager they watch", () => {
    const subs = new Subscribers();
    const a: HostEvent[] = [], b: HostEvent[] = [];
    subs.add("m-1", (e) => void a.push(e));
    subs.add("m-2", (e) => void b.push(e));
    const e: HostEvent = { type: "voice", id: "clip-1", text: "Satu kabar.", at: 5 };
    subs.emit(e);
    expect(a).toEqual([e]);
    expect(b).toEqual([e]);
  });
});

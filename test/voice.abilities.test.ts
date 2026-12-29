import { describe, expect, test } from "bun:test";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import {
  abilitiesOf, AUTO_CHECK_GAP_MS, AUTO_CHECK_KEY, checkLines, claimAutoCheck, factsOf, heardLine, heroFix, heroLine, keyFixes, LISTEN_KEY_SPOT, NOT_HEARD, runChecks,
  secondsLeft, SPEAK_KEY_SPOT, TELEGRAM_HREF, type AbilityContext, type CheckDeps, type CheckLine,
} from "../src/web/lib/voice.abilities.ts";
import type { VoiceView } from "../src/web/lib/voice.client.ts";
import { failed, fetching, hereView, LISTEN_BYTES, missing, NO_SPACE, ready, SPEAK_BYTES } from "./fixtures/speech/here.fixture.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const MONTH = { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 };
const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: MONTH };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name" | "can">): ProviderView =>
  ({ listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
const server = (o: Partial<ProviderView> = {}) => p({ id: "server", name: "Speech server", can: ["speak"], speak: 0, ...o });
const openai = (o: Partial<ProviderView> = {}) => p({ id: "openai", name: "OpenAI", can: ["listen"], listen: 0, ...o });
const openrouter = (o: Partial<ProviderView> = {}) => p({ id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], listen: 1, speak: 1, ...o });
const KEY = { keySaved: true, status: "ready" } as const;
const view = (providers: ProviderView[], listenReady: boolean, speakReady: boolean, over: Partial<SpeechView> = {}): SpeechView => ({
  cant: { listen: null, speak: null }, oldKeys: [], providers, listenReady, speakReady, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0, ...over,
});
const ALL = view([server(KEY), openai(KEY), openrouter(KEY)], true, true);
const VOICE = { settings: { enabled: true }, status: { running: true } } as unknown as VoiceView;
const CTX: AbilityContext = { telegramOn: true, telegramSetUp: true, repliesOn: 2, canRecord: true };

describe("heroLine", () => {
  test("every branch has its exact sentence", () => {
    expect(heroLine(undefined)).toMatchObject({ state: "loading", text: "Checking voice…" });
    expect(heroLine(ALL)).toMatchObject({ state: "ready", text: "Voice is ready. You can talk and your managers can talk back.", tone: "success" });
    expect(heroLine(view([openai(KEY)], true, false)).text).toBe("You can talk to your managers. Add a key that speaks so they can talk back.");
    expect(heroLine(view([server(KEY)], false, true)).text).toBe("Your managers can talk to you. Add an OpenAI or OpenRouter key so you can talk to them.");
    const gone = "Groq is no longer supported. Add an OpenAI or OpenRouter key.";
    expect(heroLine(view([server(KEY)], false, true, { notice: gone })).text).toBe(heroLine(view([server(KEY)], false, true)).text); // the notice has a line of its own
    expect(heroLine(view([openai(), server()], false, false))).toMatchObject({ state: "none", text: "Voice needs a key first. One OpenRouter key does both listening and speaking." });
    expect(heroLine(view([openai({ keySaved: true, status: "refused" })], false, false))).toEqual({ state: "none", text: "OpenAI refused its key, so voice doesn't work. Paste a new one.", tone: "danger" });
  });
  test("heroFix: one button to where the missing thing is, none when all works", () => {
    expect(heroFix(ALL)).toBeNull();
    expect(heroFix(view([openai(), openrouter()], false, false))).toEqual({ label: "Add a key", spot: "speech-openrouter" });
    expect(heroFix(view([openai({ keySaved: true, status: "refused" })], false, false))).toEqual({ label: "Fix the OpenAI key", spot: "speech-openai" });
    expect(heroFix(view([openai(KEY)], true, false))?.spot).toBe(SPEAK_KEY_SPOT);
    expect(heroFix(view([server(KEY)], false, true))?.spot).toBe(LISTEN_KEY_SPOT);
    expect(heroFix(view([server({ keySaved: true, status: "refused" }), openai(KEY), openrouter(KEY)], true, true))).toEqual({ label: "Fix Speech server", spot: "speech-server" });
    expect(heroFix(view([server(KEY), openai({ keySaved: true, status: "limit" }), openrouter(KEY)], true, true))?.label).toBe("Check OpenAI");
  });
  test("a first provider that is down, at its limit or refused names who covers", () => {
    const down = view([server({ keySaved: true, status: "down" }), openai(KEY), openrouter(KEY)], true, true);
    expect(heroLine(down)).toMatchObject({ state: "covering", text: "Voice works. Speech server is not answering; OpenRouter is covering." });
    const limit = view([server(KEY), openai({ keySaved: true, status: "limit" }), openrouter(KEY)], true, true);
    expect(heroLine(limit).text).toBe("Voice works. OpenAI is at its limit; OpenRouter is covering.");
    const none = view([server({ keySaved: true, status: "down" }), openai(KEY)], true, false);
    expect(heroLine(none).state).toBe("listen"); // nobody covers speaking: not "works"
  });
});

describe("this Mac's voice", () => {
  const mac = (providers: ProviderView[], lacks: string | null = null) => view(providers, false, true, { builtInVoice: { only: true, lacks } });

  test("no key: it says managers already speak, with an Add a key button", () => {
    const v = mac([openrouter()]);
    expect(heroLine(v)).toEqual({ state: "speak", tone: "info", text: "Your managers can already speak with this Mac's voice. Add a key so they can hear you too, with better voices." });
    expect(heroFix(v)).toEqual({ label: "Add a key", spot: "speech-openrouter" });
    expect(factsOf(v, NOW)[1]).toEqual({ label: "Speaks with", value: "This Mac's voice" });
  });

  test("a refused key is still named and fixable", () => {
    const v = mac([openai({ keySaved: true, status: "refused" })]);
    expect(heroLine(v).text).toContain("OpenAI refused its key");
    expect(heroFix(v)).toEqual({ label: "Fix the OpenAI key", spot: "speech-openai" });
  });

  test("no voice for the language is said in the replies line", () => {
    const replies = (v: SpeechView) => abilitiesOf(v, VOICE, CTX).find((a) => a.id === "replies")!;
    expect(replies(mac([openrouter()], "Indonesian")).note).toBe("This Mac has no Indonesian voice, so it reads with its default one.");
    expect(replies(mac([openrouter()])).note).toBeUndefined();
  });
});

describe("heroLine while this computer's listening files are on their way", () => {
  const MAC = { builtInVoice: { only: false, lacks: null } };
  const text = (listen = missing(LISTEN_BYTES), speak = missing(SPEAK_BYTES), over: Partial<SpeechView> = MAC) => heroLine({ ...hereView(listen, speak), ...over }).text;
  const BY_MAC = "Your managers can already talk, with this Mac's voice for now. ";
  const PLAIN = "Your managers can talk to you. ";

  test("speaking files missing, only the Mac's voice speaks: says it is the Mac's voice", () => {
    expect(text()).toStartWith(BY_MAC);
  });
  test("speaking files downloading, only the Mac's voice speaks: the same", () => {
    expect(text(fetching(12_000_000, LISTEN_BYTES), fetching(100_000_000, SPEAK_BYTES))).toStartWith(BY_MAC);
  });
  test("another ready provider speaks: as before", () => {
    const v = { ...hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES)), ...MAC };
    const providers = v.providers.map((x) => (x.id === "openrouter" ? { ...x, ...KEY, can: ["speak" as const], listen: null } : x));
    expect(heroLine({ ...v, providers }).text).toStartWith(PLAIN);
  });
  test("speaking files here: as before", () => {
    expect(text(missing(LISTEN_BYTES), ready(SPEAK_BYTES))).toStartWith(PLAIN);
  });
  test("no Mac voice and no service: no managers are said to talk", () => {
    expect(text(missing(LISTEN_BYTES), missing(SPEAK_BYTES), {})).not.toMatch(/Mac|Your managers can/);
  });
  test("listening files failed: names the Mac's voice, then the reason", () => {
    expect(text(failed(LISTEN_BYTES))).toBe(`Your managers can talk with this Mac's voice for now, but you can't talk to them yet. ${NO_SPACE}`);
  });
});

test("factsOf: who hears and speaks with their typical time and age, and this month", () => {
  const v = view([server(KEY), openai({ ...KEY, health: { ...H, p50Ms: 400, month: { ...MONTH, listenSec: 2520, usd: 0.03 } } }), openrouter({ ...KEY, health: { ...H, month: { ...MONTH, speakChars: 3100 } } })], true, true, {
    last: { listen: { id: "openai", at: ago(2), fallback: false, ms: 900 }, speak: null }, monthUsd: 0.03,
  });
  expect(factsOf(v, NOW)).toEqual([
    { label: "Hears with", value: "OpenAI · 0.4 s · 2 min ago" },
    { label: "Speaks with", value: "No one yet" },
    { label: "This month", value: "$0.03 · 42 min heard · 3,100 characters spoken" },
  ]);
});

describe("abilitiesOf", () => {
  /** `voice` null: Spoken updates not loaded yet. */
  const byId = (v: SpeechView, voice: VoiceView | null = VOICE, c = CTX) => Object.fromEntries(abilitiesOf(v, voice ?? undefined, c).map((a) => [a.id, a]));
  test("all keys, Telegram on, replies in 2 chats: everything ready, no fixes", () => {
    const a = byId(ALL);
    expect(Object.keys(a)).toEqual(["mic", "conversation", "replies", "updates", "telegram"]);
    for (const id of ["mic", "conversation", "telegram"]) expect(a[id]!.badge).toEqual({ tone: "success", text: "Ready" });
    expect(a.replies!.badge!.text).toBe("On in 2 chats");
    expect(a.updates!.badge).toBeNull(); // the switch stands in for a badge
    for (const x of Object.values(a)) expect(x.fix).toBeUndefined();
  });
  test("Telegram status unreadable: neutral line when a listening key exists, never a missing-key claim", () => {
    const { telegramSetUp: _t, ...unknown } = CTX;
    expect(byId(ALL, VOICE, unknown).telegram!.badge).toEqual({ tone: "neutral", text: "Can't check Telegram right now" });
    expect(byId(view([server(KEY)], false, true), VOICE, unknown).telegram!.badge!.text).toBe("Needs a voice-to-text key");
  });
  test("no listening key: mic, conversation and Telegram say so; the key is offered once, under the list", () => {
    const v = view([server(KEY)], false, true);
    const a = byId(v);
    for (const id of ["mic", "conversation", "telegram"]) {
      expect(a[id]!.badge!.text).toBe("Needs a voice-to-text key");
      expect(a[id]!.fix).toBeUndefined();
    }
    expect(keyFixes(v)?.fixes).toEqual([{ label: "Add a key that listens", spot: LISTEN_KEY_SPOT }]);
  });
  test("no speaking key: conversation, replies and updates say so (updates too, with no service line); one shared fix", () => {
    const v = view([openai(KEY)], true, false);
    const a = byId(v, VOICE, { ...CTX, updatesLine: "Paused: the background service isn't running" });
    for (const id of ["conversation", "replies", "updates"]) {
      expect(a[id]!.badge!.text).toBe("Needs a key that speaks");
      expect(a[id]!.fix).toBeUndefined();
    }
    expect(a.updates!.note).toBeUndefined();
    expect(keyFixes(v)?.fixes).toEqual([{ label: "Add a key that speaks", spot: SPEAK_KEY_SPOT }]);
  });
  test("no key at all: badges only, no buttons; the line points at step 1. All ready: nothing to add", () => {
    const empty = view([server(), openai(), openrouter()], false, false);
    for (const x of abilitiesOf(empty, VOICE, CTX)) expect(x.fix).toBeUndefined();
    expect(keyFixes(empty)).toEqual({ text: "Add a key in step 1 to start; each row says what it still needs.", fixes: [] });
    expect(keyFixes(ALL)).toBeNull();
  });
  test("Telegram on by default but no bot paired: says it isn't set up and links to Settings › Notifications › Telegram", () => {
    const a = byId(view([server(), openai(), openrouter()], false, false), VOICE, { ...CTX, telegramSetUp: false });
    expect(a.telegram!.badge).toEqual({ tone: "neutral", text: "Telegram isn't set up" });
    expect(a.telegram!.fix).toEqual({ label: "Set up Telegram", href: TELEGRAM_HREF });
    expect(byId(ALL, VOICE, { ...CTX, telegramSetUp: true }).telegram!.badge!.text).toBe("Ready");
  });
  test("Telegram off, no replies, no recorder, Spoken updates still loading", () => {
    const a = byId(ALL, null, { telegramOn: false, repliesOn: null, canRecord: false });
    expect(a.telegram!.badge!.text).toBe("Telegram is off");
    expect(a.telegram!.fix).toEqual({ label: "Set up Telegram", href: TELEGRAM_HREF });
    expect(a.replies!.badge).toEqual({ tone: "neutral", text: "Off · turn on in any chat" });
    expect(a.mic!.note).toBe("This browser can't record audio here.");
    expect(a.updates!.badge!.text).toBe("Checking…");
    expect(byId(ALL, VOICE, { ...CTX, repliesOn: 1 }).replies!.badge!.text).toBe("On in 1 chat");
  });
});

describe("runChecks", () => {
  test("checkLines: works, refused, not answering with who covers, the server is only reachable", () => {
    expect(checkLines(ALL, [
      { id: "openai", works: true, ms: 200 }, { id: "server", works: null, ms: null }, { id: "openrouter", works: true, ms: 300 },
    ]).map((l) => l.text)).toEqual(["OpenAI: key works · 0.2 s", "Speech server: not answering. OpenRouter covers.", "OpenRouter: key works · 0.3 s"]);
    expect(checkLines(ALL, [{ id: "server", works: true, ms: 300 }, { id: "openai", works: false, ms: 100 }]).map((l) => l.text))
      .toEqual(["Speech server: reachable · 0.3 s", "OpenAI: key refused. Paste a new one."]);
  });
  test("keys first, then the spoken test with who spoke, then the mic hint; lines stream as they come", async () => {
    const calls: string[] = [];
    const seen: CheckLine[][] = [];
    const deps: CheckDeps = {
      check: async () => { calls.push("check"); return { results: [{ id: "openai", works: true, ms: 200 }] }; },
      speak: async () => { calls.push("speak"); return { ok: true, ms: 1300 }; },
      reload: async () => { calls.push("reload"); return { ...ALL, last: { listen: null, speak: { id: "openrouter", at: ago(0), fallback: true, ms: 1300 } } }; },
    };
    const out = await runChecks(ALL, true, deps, (l) => seen.push(l));
    expect(calls).toEqual(["check", "speak", "reload"]);
    expect(out.lines.map((l) => l.text)).toEqual(["OpenAI: key works · 0.2 s", "Spoke a test sentence with OpenRouter · 1.3 s", "Now try the mic"]);
    expect(seen.length).toBe(3);
    expect(out.view?.last.speak?.id).toBe("openrouter");
  });
  test("a failed speak says why; no speaking key or a stopped host skips it; a failed check is said plainly", async () => {
    const deps: CheckDeps = { check: async () => { throw new Error("offline"); }, speak: async () => ({ ok: false, kind: "network", error: "x" }), reload: async () => ALL };
    expect((await runChecks(ALL, true, deps)).lines.map((l) => l.text)).toEqual(["Couldn't check the keys: offline", "Couldn't speak: Can't reach the speech server", "Now try the mic"]);
    let spoke = false;
    const quiet: CheckDeps = { check: async () => ({ results: [] }), speak: async () => { spoke = true; return { ok: true }; }, reload: async () => ALL };
    await runChecks(ALL, false, quiet);
    await runChecks(view([openai(KEY)], true, false), true, quiet);
    expect(spoke).toBe(false);
  });
  test("the last line is the next step: no key saved asks for one; a key that only speaks gives no mic hint", async () => {
    const none: CheckDeps = { check: async () => ({ results: [] }), speak: async () => ({ ok: true }), reload: async () => ALL };
    expect((await runChecks(view([server(), openai()], false, false), false, none)).lines.map((l) => l.text)).toEqual(["No keys yet: add one in step 1."]);
    expect((await runChecks(view([server(KEY), openai()], false, true), false, none)).lines).toEqual([]);
  });
});

test("heardLine: the transcript, who heard it and how fast; nothing heard asks to come closer", () => {
  expect(heardLine(ALL, { text: " hello there ", via: "openai", ms: 600 })).toEqual({ tone: "ok", text: "Heard: “hello there” · OpenAI · 0.6 s" });
  expect(heardLine(ALL, { text: "hi" }).text).toBe("Heard: “hi”");
  expect(heardLine(ALL, { text: "  " })).toEqual({ tone: "bad", text: NOT_HEARD });
});

test("the mic countdown reads 3, 2, 1", () => {
  expect([0, 999, 1000, 2500, 2999, 3200].map((e) => secondsLeft(e, 3000))).toEqual([3, 3, 2, 1, 1, 1]);
});

test("the check on opening runs at most once per 10 minutes per tab", () => {
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  expect(claimAutoCheck(store, NOW)).toBe(true);
  expect(m.get(AUTO_CHECK_KEY)).toBe(String(NOW));
  expect(claimAutoCheck(store, NOW + AUTO_CHECK_GAP_MS - 1)).toBe(false);
  expect(claimAutoCheck(store, NOW + AUTO_CHECK_GAP_MS)).toBe(true);
  expect(claimAutoCheck(undefined, NOW)).toBe(false);
});

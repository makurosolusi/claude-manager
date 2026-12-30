import { describe, expect, test } from "bun:test";
import type { SpeechView } from "../src/web/lib/speech.client.ts";
import {
  abilitiesOf, factsOf, fileLines, heardLine, heroLine, NOT_HEARD, runChecks, secondsLeft, TELEGRAM_HREF, type AbilityContext, type CheckDeps, type CheckLine,
} from "../src/web/lib/voice.abilities.ts";
import type { VoiceView } from "../src/web/lib/voice.client.ts";
import { CANT_VIEW, deafView, failed, hereView, LISTEN_BYTES, missing, NO_SPACE, ready, READY_VIEW, SPEAK_BYTES } from "./fixtures/speech/here.fixture.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const VOICE = { settings: { enabled: true }, status: { running: true } } as unknown as VoiceView;
const CTX: AbilityContext = { telegramOn: true, telegramSetUp: true, repliesOn: 2, canRecord: true };
const HEALTH = READY_VIEW.providers[0]!.health;
/** Listening is here, speaking can't be done. */
const MUTE: SpeechView = { ...READY_VIEW, cant: { listen: null, speak: "language" }, speakReady: false };

test("the status line while loading, and where only listening works", () => {
  expect(heroLine(undefined)).toMatchObject({ state: "loading", text: "Checking voice…" });
  expect(heroLine(MUTE)).toMatchObject({ state: "language", text: "You can talk to your managers. This computer can't speak your language yet." });
});

test("the status line names the language it can't manage", () => {
  const none: SpeechView = { ...MUTE, cant: { listen: "language", speak: "language" }, listenReady: false };
  expect(heroLine(MUTE, "id", "zh").text).toBe("You can talk to your managers. This computer can't speak Chinese yet.");
  expect(heroLine(none, "zh", "ja")).toMatchObject({ state: "language", tone: "info", text: expect.stringContaining("Voice doesn't work in Chinese yet. Text works as always. It hears ") });
  expect(heroLine(none).text).toStartWith("Voice doesn't work in your language yet.");
});

describe("factsOf", () => {
  test("who hears and speaks with their typical time and age, and this month, with no price", () => {
    const v = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES), { monthUsd: 3, last: { listen: { id: "local", model: "Moonshine", at: ago(2), fallback: false, ms: 900 }, speak: null } },
      { health: { ...HEALTH, p50Ms: 400, month: { usd: 0, listenSec: 2520, speakChars: 3100, unpriced: 0 } } });
    expect(factsOf(v, NOW)).toEqual([
      { label: "Hears with", value: "This computer · Moonshine · 0.4 s · 2 min ago" }, { label: "Speaks with", value: "Not used yet" }, { label: "This month", value: "42 min heard · 3,100 characters spoken" },
    ]);
  });
  test("a call through a service from before says nothing about now; the Mac's own voice is named", () => {
    const old = { ...READY_VIEW, last: { listen: { id: "openai", at: ago(2), fallback: false, ms: 900 }, speak: null }, builtInVoice: { only: true, lacks: null } } as unknown as SpeechView;
    expect(factsOf(old, NOW).map((f) => f.value)).toEqual(["Not used yet", "This Mac's voice", "Nothing yet"]);
  });
});

describe("abilitiesOf", () => {
  /** `voice` null: Spoken updates not loaded yet. */
  const byId = (v: SpeechView, voice: VoiceView | null = VOICE, c = CTX) => Object.fromEntries(abilitiesOf(v, voice ?? undefined, c).map((a) => [a.id, a]));
  test("files here, Telegram on, replies in 2 chats: everything ready, no fixes", () => {
    const a = byId(READY_VIEW);
    expect(Object.keys(a)).toEqual(["mic", "conversation", "replies", "updates", "telegram"]);
    for (const id of ["mic", "conversation", "telegram"]) expect(a[id]!.badge).toEqual({ tone: "success", text: "Ready" });
    expect(a.replies!.badge!.text).toBe("On in 2 chats");
    expect(a.updates!.badge).toBeNull(); // the switch stands in for a badge
    for (const x of Object.values(a)) expect(x.fix).toBeUndefined();
  });
  test("a language it can't hear stops the mic, conversations and voice notes; spoken replies go on", () => {
    const a = byId(deafView());
    for (const id of ["mic", "conversation", "telegram"]) expect(a[id]!.badge).toEqual({ tone: "neutral", text: "Not in this language yet" });
    expect(a.replies!.badge!.text).toBe("On in 2 chats");
  });
  test("where it can't speak, or nothing runs, spoken updates have no switch", () => {
    expect(byId(MUTE).updates!.badge!.text).toBe("Not in this language yet");
    for (const x of abilitiesOf(CANT_VIEW, VOICE, CTX)) expect(x.badge!.text).toBe("Not on this computer");
  });
  test("Telegram status unreadable: neutral line when listening works, else what listening says", () => {
    const { telegramSetUp: _t, ...unknown } = CTX;
    expect(byId(READY_VIEW, VOICE, unknown).telegram!.badge).toEqual({ tone: "neutral", text: "Can't check Telegram right now" });
    expect(byId(deafView(), VOICE, unknown).telegram!.badge!.text).toBe("Not in this language yet");
  });
  test("Telegram on by default but no bot paired: says it isn't set up and links to Settings › Notifications › Telegram", () => {
    const a = byId(READY_VIEW, VOICE, { ...CTX, telegramSetUp: false });
    expect(a.telegram).toMatchObject({ badge: { tone: "neutral", text: "Telegram isn't set up" }, fix: { label: "Set up Telegram", href: TELEGRAM_HREF } });
  });
  test("Telegram off, no replies, no recorder, Spoken updates still loading", () => {
    const a = byId(READY_VIEW, null, { telegramOn: false, repliesOn: null, canRecord: false });
    expect(a.telegram).toMatchObject({ badge: { text: "Telegram is off" }, fix: { label: "Set up Telegram", href: TELEGRAM_HREF } });
    expect(a.replies!.badge).toEqual({ tone: "neutral", text: "Off · turn on in any chat" });
    expect(a.mic!.note).toBe("This browser can't record audio here.");
    expect(a.updates!.badge!.text).toBe("Checking…");
    expect(byId(READY_VIEW, VOICE, { ...CTX, repliesOn: 1 }).replies!.badge!.text).toBe("On in 1 chat");
  });
  test("the Mac has no voice for the language: said in the replies line", () => {
    const replies = (lacks: string | null) => byId({ ...READY_VIEW, builtInVoice: { only: true, lacks } }).replies!.note;
    expect(replies("Indonesian")).toBe("This Mac has no Indonesian voice, so it reads with its default one.");
    expect(replies(null)).toBeUndefined();
  });
});

describe("Test everything", () => {
  const FILES = ["Listening: Ready · 34 MB", "Speaking: Ready · 156 MB"];
  const words = (l: CheckLine[]) => l.map((x) => x.text);
  test("the files of each role: here, on their way, failed, or not in his language", () => {
    expect(fileLines(READY_VIEW)).toEqual(FILES.map((text) => ({ tone: "ok", text })));
    expect(fileLines(hereView(failed(LISTEN_BYTES), missing(SPEAK_BYTES))).map((l) => l.tone)).toEqual(["bad", "info"]);
    expect(fileLines(hereView(failed(LISTEN_BYTES), missing(SPEAK_BYTES)))[0]!.text).toBe(`Listening: ${NO_SPACE}`);
    expect(fileLines(deafView(), "French")[0]).toMatchObject({ tone: "info", text: expect.stringContaining("French") });
  });
  test("files first, then the spoken sentence, then the mic hint; lines stream as they come", async () => {
    const calls: string[] = [];
    const seen: CheckLine[][] = [];
    const deps: CheckDeps = { speak: async () => { calls.push("speak"); return { ok: true, ms: 1300 }; }, reload: async () => { calls.push("reload"); return READY_VIEW; } };
    const out = await runChecks(READY_VIEW, true, deps, (l) => seen.push(l));
    expect(calls).toEqual(["speak", "reload"]);
    expect(words(out.lines)).toEqual([...FILES, "Spoke a test sentence · 1.3 s", "Now try the mic"]);
    expect(seen).toHaveLength(3);
    expect(out.view).toBe(READY_VIEW);
  });
  test("a failed sentence says why; a stopped host or no speaking skips it", async () => {
    const deps: CheckDeps = { speak: async () => ({ ok: false, error: "The files are damaged." }), reload: async () => READY_VIEW };
    expect(words((await runChecks(READY_VIEW, true, deps)).lines)).toEqual([...FILES, "Couldn't speak: The files are damaged.", "Now try the mic"]);
    let spoke = false;
    const quiet: CheckDeps = { speak: async () => { spoke = true; return { ok: true }; }, reload: async () => READY_VIEW };
    await runChecks(READY_VIEW, false, quiet);
    await runChecks(MUTE, true, quiet);
    expect(spoke).toBe(false);
    expect(words((await runChecks(deafView(), true, quiet)).lines).at(-1)).toBe("Spoke a test sentence"); // it can't hear: no mic hint
  });
});

test("heardLine: the transcript and how fast; nothing heard asks to come closer", () => {
  expect(heardLine({ text: " hello there ", via: "local", ms: 600 })).toEqual({ tone: "ok", text: "Heard: “hello there” · 0.6 s" });
  expect(heardLine({ text: "hi" }).text).toBe("Heard: “hi”");
  expect(heardLine({ text: "  " })).toEqual({ tone: "bad", text: NOT_HEARD });
});

test("the mic countdown reads 3, 2, 1", () => {
  expect([0, 999, 1000, 2500, 2999, 3200].map((e) => secondsLeft(e, 3000))).toEqual([3, 3, 2, 1, 1, 1]);
});

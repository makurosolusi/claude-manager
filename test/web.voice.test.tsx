import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceRows } from "../src/web/components/voice.settings.tsx";
import { inputDue, SEEN_EVERY_MS } from "../src/web/lib/use.voice.seen.ts";
import { audioReady, BLOCKED_TEXT, browserVoiceOn, ClipPlayer, noteInput, onVoiceEvent, resetVoiceBrowser, setBrowserVoice, soundBlocked, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { agoText, statusLines, VOICE_TOKEN_CLI, VOICE_WAITING_TEXT, type VoiceSettings, type VoiceStatus } from "../src/web/lib/voice.client.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const settings: VoiceSettings = { enabled: true, where: "auto", awayMin: 5, maxPerHour: 6, baseUrl: "https://tts.example/v1", model: "m-1", voice: "F1", lang: null };
const status: VoiceStatus = { enabled: true, token: true, route: "computer", lastSpokenAt: NOW - 3 * 60_000, lastError: null, voices: ["F1", "F2", "M1"] };
const noop = () => {};
const memoryStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const render = (view: Parameters<typeof VoiceRows>[0]["view"], disabled = false) =>
  renderToStaticMarkup(createElement(VoiceRows, { view, now: NOW, disabled, browser: { on: true, blocked: false, set: noop }, onSet: noop, onTest: noop }));

describe("Manager voice settings", () => {
  test("shows status in plain words, every control and a collapsed Advanced fold", () => {
    const html = render({ settings, status });
    for (const t of ["On", "on this computer", "3 min ago", "none", "Speak updates", "Where", "This computer", "Telegram", "Away after (minutes)", "Test voice", "Advanced", "Speech server", "Model", "Language"]) expect(html).toContain(t);
    expect(html).toContain('<option value="M1">M1</option>');
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).not.toContain("voice.");
    expect(html).not.toContain(VOICE_TOKEN_CLI);
  });

  test("without a token one plain line gives the command, not starting with the program name", () => {
    const html = render({ settings, status: { ...status, token: false } });
    expect(html).toContain(VOICE_TOKEN_CLI);
    expect(html).toContain("On, but it needs a speech token");
    expect(html).toMatch(/<p[^>]*>Run <code[^>]*>claude-manager secret set tts-token<\/code> in a terminal/);
  });

  test("a host that does not answer shows the waiting text and a disabled Test voice", () => {
    const html = render({ settings, status: null, hostDown: true });
    expect(html).toContain(VOICE_WAITING_TEXT);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Test voice/);
  });

  test("a read-only page disables every control; a problem shows in words", () => {
    const html = render({ settings, status: { ...status, lastError: "The speech server refused the token" } }, true);
    expect(html).toContain("The speech server refused the token");
    // The only live control is this browser's own switch: it is saved in the browser, not on the server.
    expect([...html.matchAll(/<(input|select)(?![^>]*disabled)[^>]*>/g)].map((m) => m[0])).toEqual(['<input type="checkbox" role="switch" class="size-5" checked=""/>']);
  });

  test("the status lines say off, text-only and never spoken", () => {
    const lines = statusLines({ ...status, enabled: false, route: "text", lastSpokenAt: null }, NOW);
    expect(lines.map((l) => l.value)).toEqual(["Off", "nowhere", "never", "none"]);
    expect(agoText(NOW - 90_000_000, NOW)).toBe("1 d ago");
    expect(agoText(new Date(NOW - 30_000).toISOString(), NOW)).toBe("just now");
  });
});

describe("browser voice", () => {
  beforeEach(() => { resetVoiceBrowser(); (globalThis as any).localStorage = memoryStorage(); });
  afterEach(() => { delete (globalThis as any).localStorage; });
  const ev: VoiceEvent = { type: "voice", id: "c1", text: "Rina is done", at: NOW };
  const run = (visible: boolean) => {
    const out = { queued: [] as string[], toasts: [] as string[] };
    onVoiceEvent(ev, { visible, enqueue: (id) => out.queued.push(id), toast: (t) => out.toasts.push(t.text) });
    return out;
  };

  test("a visible tab shows the toast and plays; a hidden one plays only after a click", () => {
    expect(run(true)).toEqual({ queued: ["c1"], toasts: ["Rina is done"] });
    expect(run(false)).toEqual({ queued: [], toasts: [] });
    expect(noteInput()).toBe(true);
    expect(noteInput()).toBe(false);
    expect(run(false)).toEqual({ queued: ["c1"], toasts: [] });
  });

  test("the per-browser switch defaults to on and turning it off silences the tab", () => {
    expect(browserVoiceOn()).toBe(true);
    setBrowserVoice(false);
    expect(browserVoiceOn()).toBe(false);
    expect(audioReady()).toBe(false);
    expect(run(true)).toEqual({ queued: [], toasts: ["Rina is done"] });
  });

  test("the player plays clips one at a time and skips a missing one", async () => {
    const played: string[] = [];
    let inFlight = 0;
    let maxFlight = 0;
    const audio = { src: "", onended: null as (() => void) | null, onerror: null as (() => void) | null,
      async play() { inFlight++; maxFlight = Math.max(maxFlight, inFlight); played.push(this.src); await Promise.resolve(); inFlight--; this.onended?.(); } };
    const player = new ClipPlayer({ audio, fetchClip: async (id) => (id === "gone" ? null : new Blob([id])), makeUrl: () => "blob:x", revoke: () => undefined });
    for (const id of ["a", "gone", "b", "../bad"]) player.enqueue(id);
    await new Promise((r) => setTimeout(r, 20));
    expect(played).toEqual(["blob:x", "blob:x"]);
    expect(maxFlight).toBe(1);
  });

  test("a browser that refuses to play is noted as blocked and the queue goes on", async () => {
    let blockedCalls = 0;
    const audio = { src: "", onended: null, onerror: null, play: () => Promise.reject(new DOMException("no", "NotAllowedError")) };
    const player = new ClipPlayer({ audio, fetchClip: async () => new Blob(["x"]), makeUrl: () => "blob:x", revoke: () => undefined, onBlocked: () => { blockedCalls++; } });
    player.enqueue("a");
    player.enqueue("b");
    await new Promise((r) => setTimeout(r, 20));
    expect([blockedCalls, soundBlocked()]).toEqual([2, true]);
  });

  test("the settings show the switch, the This browser choice and the blocked line", () => {
    const view = { settings, status };
    const html = (blocked: boolean) => renderToStaticMarkup(createElement(VoiceRows, { view, now: NOW, disabled: false, browser: { on: true, blocked, set: noop }, onSet: noop, onTest: noop }));
    expect(html(false)).toContain("Play voice in this browser");
    expect(html(false)).toContain("This browser</option>");
    expect(html(false)).not.toContain(BLOCKED_TEXT);
    expect(html(true)).toContain(BLOCKED_TEXT);
  });
});

describe("seen ping", () => {
  test("the page pings every 60 s while visible; real input is reported at once the first time, then once a minute", () => {
    expect(SEEN_EVERY_MS).toBe(60_000);
    expect(inputDue(true, NOW, NOW)).toBe(true);
    expect(inputDue(false, NOW - SEEN_EVERY_MS + 1, NOW)).toBe(false);
    expect(inputDue(false, NOW - SEEN_EVERY_MS, NOW)).toBe(true);
  });
});

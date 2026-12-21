import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceRows } from "../src/web/components/voice.settings.tsx";
import { inputDue, SEEN_EVERY_MS } from "../src/web/lib/use.voice.seen.ts";
import { audioReady, BLOCKED_TEXT, browserVoiceOn, ClipPlayer, noteInput, onVoiceEvent, resetVoiceBrowser, setBrowserVoice, soundBlocked, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { agoText, problemWords, statusLines, VOICE_DOWN_TEXT, VOICE_NEEDS_KEY_TEXT, VOICE_WAITING_TEXT, type VoiceSettings, type VoiceStatus } from "../src/web/lib/voice.client.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const settings: VoiceSettings = { enabled: true, where: "auto", awayMin: 5, maxPerHour: 6, whenPresent: false, telegram: false, baseUrl: "https://tts.example/v1", model: "m-1", voice: "F1", lang: null };
const status: VoiceStatus = { enabled: true, token: true, route: "computer", lastSpokenAt: NOW - 3 * 60_000, lastError: null, voices: ["F1", "F2", "M1"] };
const noop = () => {};
const memoryStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const render = (view: Parameters<typeof VoiceRows>[0]["view"], disabled = false) =>
  renderToStaticMarkup(createElement(VoiceRows, { view, now: NOW, disabled, browser: { on: true, blocked: false, set: noop }, onSet: noop, onTest: noop }));

describe("Manager voice settings", () => {
  test("shows status in plain words, every control and a collapsed Advanced fold", () => {
    const html = render({ settings, status });
    for (const t of ["On", "on this computer", "3 min ago", "none", "Speak updates", "Where", "This computer", "Telegram", "Away after (minutes)", "Test voice", "Speech server", "Model", "Language", "Speech server key", "Key saved", "Replace", "Remove"]) expect(html).toContain(t);
    expect(html).toContain('<option value="M1">M1</option>');
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).not.toContain("voice.");
    expect(html).not.toContain(">Advanced<"); // one fold only: the page level one
    expect(html).not.toContain("claude-manager");
  });

  test("without a key the card asks for it with a masked field and shows no command", () => {
    const html = render({ settings, status: { ...status, token: false } });
    expect(html).toContain(VOICE_NEEDS_KEY_TEXT);
    expect(html).toContain("On, but it needs the speech server key");
    expect(html).toMatch(/<input[^>]*type="password"/);
    expect(html).not.toContain("secret set");
    expect(html).not.toContain("terminal");
  });

  test("a saved key shows Key saved with Replace and Remove, and never the key", () => {
    const html = render({ settings, status, keySaved: true });
    expect(html).toContain("Key saved");
    expect(html).not.toMatch(/type="password"/);
    expect(html).not.toContain(VOICE_NEEDS_KEY_TEXT);
  });

  test("a stopped service says the voice is paused; an old host keeps the update text; both disable Test voice", () => {
    const down = render({ settings, status: null, hostDown: true });
    expect(down).toContain(VOICE_DOWN_TEXT.replace("'", "&#x27;")); // the markup escapes the apostrophe
    expect(down).not.toContain(VOICE_WAITING_TEXT);
    expect(down).toMatch(/<button[^>]*disabled=""[^>]*>Test voice/);
    const old = render({ settings, status: null, hostOld: true });
    expect(old).toContain(VOICE_WAITING_TEXT);
    expect(old).not.toContain(VOICE_DOWN_TEXT);
  });

  test("speech failures read in plain words by kind", () => {
    expect(problemWords("auth", "speech server: 401")).toBe("The speech server refused the key");
    expect(problemWords("network", "x")).toBe("Can't reach the speech server");
    expect(problemWords("timeout", "x")).toBe("Can't reach the speech server");
    expect(problemWords(null, "No speech key is stored yet")).toBe("No speech key is stored yet");
    expect(statusLines({ ...status, lastError: "speech server: 401", lastErrorKind: "auth" }, NOW).at(-1)).toEqual({ label: "Last problem", value: "The speech server refused the key", bad: true });
  });

  test("the switches are 44 px tap areas on phones, not 20 px checkboxes", () => {
    const html = render({ settings, status });
    expect(html).toMatch(/role="switch"[^>]*aria-label="Speak updates"[^>]*max-sm:size-11/);
    expect(html).toMatch(/role="switch"[^>]*aria-label="Play voice in this browser"/);
    expect(html).not.toContain('type="checkbox"');
  });

  test("a read-only page disables every control; a problem shows in words", () => {
    const html = render({ settings, status: { ...status, lastError: "The speech server refused the token" } }, true);
    expect(html).toContain("The speech server refused the token");
    // The only live control is this browser's own switch: it is saved in the browser, not on the server.
    expect([...html.matchAll(/<(input|select|button)(?![^>]*disabled="")[^>]*>/g)].map((m) => m[0])).toEqual([expect.stringContaining('aria-label="Play voice in this browser"')]);
  });

  test("the at-the-screen switch is shown and changes what Speaks now says", () => {
    expect(render({ settings, status }, true)).toContain("Also speak while I&#x27;m at the screen");
    const off = statusLines({ ...status, route: "text" }, NOW).find((l) => l.label === "Speaks now")!.value;
    const on = statusLines({ ...status, route: "text" }, NOW, true).find((l) => l.label === "Speaks now")!.value;
    expect(off).toContain("you are here");
    expect(on).toContain("no dashboard tab with sound on");
  });

  test("the Telegram switch is shown; Where hides Telegram while it is off and Speaks now says why", () => {
    const html = render({ settings, status }, true);
    expect(html).toContain("Send voice notes on Telegram");
    expect(html).not.toContain(">Telegram</option>");
    expect(render({ settings: { ...settings, telegram: true }, status }, true)).toContain(">Telegram</option>");
    expect(statusLines({ ...status, route: "text" }, NOW).find((l) => l.label === "Speaks now")!.value).toContain("Telegram voice notes are off");
    expect(statusLines({ ...status, route: "text" }, NOW, false, true).find((l) => l.label === "Speaks now")!.value).not.toContain("Telegram voice notes are off");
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

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceRows } from "../src/web/components/voice.settings.tsx";
import { inputDue, SEEN_EVERY_MS } from "../src/web/lib/use.voice.seen.ts";
import { audioReady, BLOCKED_TEXT, browserVoiceOn, ClipPlayer, noteInput, onVoiceEvent, resetVoiceBrowser, setBrowserVoice, soundBlocked, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { agoText, NO_SPEAK_KEY_TEXT, problemWords, statusLines, summaryLine, voiceLabel, VOICE_WAITING_TEXT, type VoiceSettings, type VoiceStatus } from "../src/web/lib/voice.client.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const settings: VoiceSettings = { enabled: true, where: "auto", awayMin: 5, maxPerHour: 6, whenPresent: false, baseUrl: "https://tts.example/v1", model: "m-1", voice: "F1", lang: null };
const status: VoiceStatus = { enabled: true, token: true, route: "computer", lastSpokenAt: NOW - 3 * 60_000, lastError: null, voices: ["F1", "F2", "M1"] };
const noop = () => {};
const memoryStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const render = (view: Parameters<typeof VoiceRows>[0]["view"], disabled = false) =>
  renderToStaticMarkup(createElement(VoiceRows, { view, now: NOW, disabled, browser: { on: true, blocked: false, set: noop }, onSet: noop }));
const PREVIEW_OFF = /<button(?=[^>]*disabled="")[^>]*aria-label="Preview Female 1"/;
const PREVIEW_ON = /<button(?![^>]*disabled="")[^>]*aria-label="Preview Female 1"/;

describe("Spoken updates settings", () => {
  test("shows what it would do now in plain words, every control and closed folds", () => {
    const html = render({ settings, status });
    for (const t of ["on this computer", "Last spoke: 3 min ago", "Last problem: none", "Speak updates when I&#x27;m away", "Where", "This computer", "Away after (minutes)", "More options", "Speech server", "Model", "Language"]) expect(html).toContain(t);
    for (const t of ["Test voice", "Speech server key", "Open Speech providers", "Speaks now"]) expect(html).not.toContain(t);
    expect(html).toMatch(/<input type="radio"[^>]*value="M1"[^>]*\/>Male 1<\/label>/);
    expect(html).toContain('aria-label="Preview Female 2"');
    expect(html).toContain("Ready. Right now it would speak on this computer.");
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).not.toContain("voice.");
    expect(html).not.toContain(">Advanced<"); // one fold only: the page level one
    expect(html).not.toContain("claude-manager");
  });

  test("without a key it says so and points to Speech providers in words; no key row, no link, no command", () => {
    const html = render({ settings, status: { ...status, token: false } });
    expect(html).toContain(NO_SPEAK_KEY_TEXT);
    expect(html).toMatch(PREVIEW_OFF);
    expect(html).not.toContain("focus=speech-server");
    expect(html).not.toContain("Add the key in Speech providers");
    expect(html).not.toMatch(/type="password"/);
    expect(html).not.toContain("secret set");
    expect(html).not.toContain("terminal");
  });

  test("only an OpenRouter key (no speech server key) still counts as ready to speak", () => {
    const view = { settings, status: { ...status, token: false }, keySaved: false, speakReady: true };
    const html = render(view);
    expect(html).not.toContain("Paused");
    expect(html).toContain("Ready. Right now it would speak on this computer.");
    expect(html).toMatch(PREVIEW_ON);
    expect(statusLines(view.status, NOW, false, true)[0]!.value).toBe("On");
    expect(summaryLine({ ...view, speakReady: false }, true).text).toBe(NO_SPEAK_KEY_TEXT);
  });

  test("More options and Speech server are closed folds that hold the moved rows and keep their spots", () => {
    const html = render({ settings, status, keySaved: true });
    const more = html.indexOf(">More options</summary>");
    const server = html.indexOf(">Speech server</summary>");
    expect(more).toBeGreaterThan(html.indexOf('data-spot="voice-enabled"'));
    for (const spot of ["voice-browser", "voice-present"]) {
      expect(html.indexOf(`data-spot="${spot}"`)).toBeGreaterThan(more);
      expect(html.indexOf(`data-spot="${spot}"`)).toBeLessThan(server);
    }
    expect(html.indexOf('data-spot="voice-server"')).toBeGreaterThan(server);
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).not.toContain('data-spot="voice-test"'); // Test everything lives in the Voice status card
  });

  test("a stopped service says the voice is paused; an old host keeps the update text; both disable previews", () => {
    const down = render({ settings, status: null, hostDown: true, keySaved: true });
    expect(down).toContain("Paused: the background service isn&#x27;t running."); // the markup escapes the apostrophe
    expect(down).not.toContain(VOICE_WAITING_TEXT);
    expect(down).toMatch(PREVIEW_OFF);
    const old = render({ settings, status: null, hostOld: true, keySaved: true });
    expect(old).toContain(VOICE_WAITING_TEXT);
    expect(old).toMatch(PREVIEW_OFF);
  });

  test("a voice that could not start says why in plain words, never the update text", () => {
    const html = render({ settings, status: { ...status, running: false, reason: "The voice could not start: boom" }, keySaved: true });
    expect(html).toContain("Paused: The voice could not start: boom.");
    expect(html).not.toContain(VOICE_WAITING_TEXT);
    expect(html).toMatch(PREVIEW_OFF);
  });

  test("voices read as friendly names; the model offers Automatic first, then what the server lists", () => {
    expect(["F1", "F5", "M3", "alloy", "F10x"].map(voiceLabel)).toEqual(["Female 1", "Female 5", "Male 3", "alloy", "F10x"]);
    const html = render({ settings: { ...settings, model: "auto" }, status: { ...status, models: ["whisper-1", "supertonic-3"], model: "supertonic-3" }, keySaved: true });
    expect(html).toMatch(/<option value="auto" selected="">Automatic \(supertonic-3\)<\/option><option value="whisper-1">whisper-1<\/option><option value="supertonic-3">/);
  });

  test("the summary says where it would speak, or why it is quiet", () => {
    const view = { settings, status: { ...status, route: "browser" as const }, keySaved: true };
    expect(summaryLine(view, true).text).toBe("Ready. Right now it would speak in this browser.");
    expect(summaryLine(view, false).text).toBe("Ready. Right now it would speak in a browser tab.");
    expect(summaryLine({ ...view, settings: { ...settings, enabled: false } }, true).ok).toBe(false);
  });

  test("the Speech server fold has a chevron that turns and a 44 px summary", () => {
    const html = render({ settings, status });
    expect(html).toMatch(/<summary class="[^"]*min-h-11[^"]*hover:[^"]*focus-ring-inset[^"]*"><svg[^>]*group-open\/fold:rotate-90[^>]*>.*?<\/svg>Speech server<\/summary>/);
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
    expect(html).toMatch(/role="switch"[^>]*aria-label="Speak updates when I&#x27;m away"[^>]*max-sm:size-11/);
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

  test("no Telegram anywhere on the card: no switch, no Where choice, no voice-note wording", () => {
    const html = render({ settings, status }, true);
    expect(html).not.toContain("Telegram");
    expect(html).not.toContain("voice note");
    expect(html).toContain(">This browser</option>");
    expect(statusLines({ ...status, route: "text" }, NOW).find((l) => l.label === "Speaks now")!.value).not.toContain("Telegram");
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
    const html = (blocked: boolean) => renderToStaticMarkup(createElement(VoiceRows, { view, now: NOW, disabled: false, browser: { on: true, blocked, set: noop }, onSet: noop }));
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

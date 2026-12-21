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
  renderToStaticMarkup(createElement(VoiceRows, { view, now: NOW, disabled, browser: { on: true, blocked: false, set: noop }, onSet: noop, onTest: noop }));

describe("Manager voice settings", () => {
  test("shows status in plain words, every control and a collapsed Advanced fold", () => {
    const html = render({ settings, status });
    for (const t of ["On", "on this computer", "3 min ago", "none", "Speak updates", "Where", "This computer", "Away after (minutes)", "Test voice", "Speech server", "Model", "Language", "Speech server key", "Key saved", "Open Speech providers"]) expect(html).toContain(t);
    expect(html).toMatch(/<input type="radio"[^>]*value="M1"[^>]*\/>Male 1<\/label>/);
    expect(html).toContain('aria-label="Preview Female 2"');
    expect(html).toContain("Ready. Right now it would speak on this computer.");
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).not.toContain("voice.");
    expect(html).not.toContain(">Advanced<"); // one fold only: the page level one
    expect(html).not.toContain("claude-manager");
  });

  test("without a key the card links to Speech providers, which holds the key, and shows no command", () => {
    const html = render({ settings, status: { ...status, token: false } });
    expect(html).toContain(NO_SPEAK_KEY_TEXT);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Test voice/);
    expect(html).toContain("On, but it needs a key for OpenRouter or the speech server");
    expect(html).toContain('href="#/settings/voice?focus=speech-server"');
    expect(html).toContain("Add the key in Speech providers");
    expect(html).not.toMatch(/type="password"/);
    expect(html).not.toContain("secret set");
    expect(html).not.toContain("terminal");
  });

  test("only an OpenRouter key (no speech server key) still counts as ready to speak", () => {
    const view = { settings, status: { ...status, token: false }, keySaved: false, speakReady: true };
    const html = render(view);
    expect(html).not.toContain("Paused");
    expect(html).toContain("Ready. Right now it would speak on this computer.");
    expect(html).not.toMatch(/Speaks now<\/dt><dd[^>]*>nowhere/);
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>Test voice/);
    expect(html).toContain("No key yet. Paste it in Speech providers."); // the speech server row still says its own key is missing
    expect(statusLines(view.status, NOW, false, true)[0]!.value).toBe("On");
    expect(summaryLine({ ...view, speakReady: false }, true).text).toBe(NO_SPEAK_KEY_TEXT);
  });

  test("a saved key shows Key saved with Replace and Remove, and never the key", () => {
    const html = render({ settings, status, keySaved: true });
    expect(html).toContain("Key saved");
    expect(html).not.toMatch(/type="password"/);
    expect(html).not.toContain("Paused");
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>Test voice/); // a saved key and a running host: Test voice works
  });

  test("a stopped service says the voice is paused; an old host keeps the update text; both disable Test voice", () => {
    const down = render({ settings, status: null, hostDown: true, keySaved: true });
    expect(down).toContain("Paused: the background service isn&#x27;t running."); // the markup escapes the apostrophe
    expect(down).not.toContain(VOICE_WAITING_TEXT);
    expect(down).toMatch(/<button[^>]*disabled=""[^>]*>Test voice/);
    const old = render({ settings, status: null, hostOld: true, keySaved: true });
    expect(old).toContain(VOICE_WAITING_TEXT);
    expect(old).toMatch(/<button[^>]*disabled=""[^>]*>Test voice/);
  });

  test("a voice that could not start says why in plain words, never the update text", () => {
    const html = render({ settings, status: { ...status, running: false, reason: "The voice could not start: boom" }, keySaved: true });
    expect(html).toContain("Paused: The voice could not start: boom.");
    expect(html).not.toContain(VOICE_WAITING_TEXT);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Test voice/);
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

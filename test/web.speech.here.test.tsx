import { afterEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { press, installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import { LiveWordsRow, liveWordsShown } from "../src/web/components/live.preview.row.tsx";
import { VoiceBody, VoicePage } from "../src/web/components/voice.page.tsx";
import { OldKeys } from "../src/web/components/voice.step.connect.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { settingItems } from "../src/web/lib/palette.settings.ts";
import type { SpeechView } from "../src/web/lib/speech.client.ts";
import type { ModelsState } from "../src/web/lib/speech.models.client.ts";
import { ENTRIES } from "../src/web/lib/settings.registry.ts";
import { CANT_VIEW, deafView, failed, fetching, hereView, LISTEN_BYTES, missing, NO_SPACE, OLD_KEYS, ready, READY_VIEW, SPEAK_BYTES, spoken } from "./fixtures/speech/here.fixture.ts";

// Settings › Voice with only this computer on it.

const noop = () => {};
const Anchor = ({ id, children }: { id: string; children: ReactNode }) => <div id={`setting-${id}`}>{children}</div>;
const config = (settings: Record<string, unknown>) => ({ etag: "1", local: true, settings: Object.entries(settings).map(([key, value]) => ({ key, value })) }) as never;
const voice = { settings: { enabled: true, where: "auto", awayMin: 5, maxPerHour: 6, whenPresent: false, baseUrl: "", model: "m", voice: "F2", lang: null }, status: { running: true, timing: [] } } as never;
interface Over { write?: boolean; error?: Error; owner?: string; voices?: ModelsState }
const page = (view: SpeechView | undefined, { write = true, error, owner, voices = { data: spoken(), error: undefined } }: Over = {}) => renderToStaticMarkup(
  <VoiceBody write={write} config={config({ "speech.livePreview": true, ownerLanguage: owner })} Anchor={Anchor} speech={{ view, error }} voice={{ view: voice, error: undefined }} voices={voices} now={0} checking={false} lines={[]} message={null}
    telegram={{ on: true, setUp: true }} repliesOn={0} browser={{ on: false, blocked: false, set: noop }} onTest={noop} onReload={noop} onView={noop} onConfig={noop} onVoice={async () => {}} onSet={noop} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");
const row = (html: string, role: string) => { const at = html.indexOf(`data-files="${role}"`); return html.slice(at, role === "listen" ? html.indexOf('data-files="speak"') : html.indexOf("<details", at)); };
/** Nothing of a paid service may stand on the page: names, prices, keys, an order. "Old keys" are the one place that names them. */
const SERVICES = /openai|openrouter|groq|whisper|\bservices?\b|provider|optional|\bfree\b|\$\d|price|cost|limit|add a key|key saved|fallback|automatic|type="password"|Move [^"]* up/i;
const STATES: [string, SpeechView][] = [
  ["ready", READY_VIEW], ["missing", hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES))], ["on their way", hereView(ready(LISTEN_BYTES), fetching(60_000_000, SPEAK_BYTES))],
  ["failed", hereView(failed(LISTEN_BYTES), missing(SPEAK_BYTES))], ["French", deafView()], ["can't run", CANT_VIEW],
];

describe("Settings › Voice", () => {
  test.each(STATES)("no service, price, key or order anywhere: %s", (_name, view) => {
    const words = text(page(view, { owner: "French" })).replace(/less than 1 GB is free|OpenRAIL-M: free|hands free/g, ""); // disk space, the voices' own licence, conversation mode
    expect(SERVICES.exec(words)?.[0]).toBeUndefined();
    expect(page(view)).not.toMatch(/type="password"|role="tab"|type="radio"[^>]*name="provider/);
  });

  test("files here: one sentence, then This computer, Your voice, Try it and one closed fold; nothing to press for the files", () => {
    const html = page(READY_VIEW);
    expect(text(html)).toContain("Voice is ready. You can talk and your managers can talk back, all on this computer.");
    const at = ["voice-status-line", "This computer</h2>", "Your voice</h2>", "Try it</h2>", "More voice settings"].map((s) => html.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(row(html, "listen")).toContain("Ready · 34 MB");
    expect(row(html, "speak")).toContain("Ready · 156 MB");
    for (const t of ["Get it now", "Try again", "Old keys"]) expect(html).not.toContain(t);
    const more = html.slice(at[4]);
    for (const t of ["Test everything", "Try the mic", "Hears with", "What voice can do", "Sound cues", "Interrupt by talking", "Subtitles", "Companion", "Spoken updates"]) expect(more).toContain(t);
  });

  test("files on their way or failed: how far, or why, and one button", () => {
    const html = page(hereView(fetching(0, LISTEN_BYTES), fetching(60_000_000, SPEAK_BYTES)));
    expect(row(html, "listen")).toContain("Getting its files · starting");
    expect(row(html, "listen")).not.toContain("aria-valuenow");
    expect(row(html, "speak")).toContain("Getting its files · 60 of 156 MB");
    expect(row(html, "speak")).toMatch(/role="progressbar" aria-valuemin="0" aria-valuemax="156" aria-valuenow="60" aria-label="Speaking files"/);
    const none = page(hereView(missing(LISTEN_BYTES), failed(SPEAK_BYTES)));
    expect(row(none, "listen")).toContain("Get it now</button>");
    expect(row(none, "speak")).toContain(NO_SPACE);
    expect(row(none, "speak")).toContain("Try again</button>");
  });

  test("a French owner: what it can't hear and what it can; listening is not offered to try, speaking is", () => {
    const html = page(deafView(), { owner: "French" });
    expect(text(html)).toContain("Your managers can talk to you. This computer can't hear French yet. It hears Indonesian, Malay, English, Spanish, Italian and Portuguese.");
    expect(html).not.toContain('data-spot="speech-try-listen"');
    expect(html).toContain('data-spot="speech-try-speak"');
    expect(html).not.toContain('data-spot="speech-live"');
    expect(row(html, "listen")).not.toContain("Get it now");
  });

  test("nothing runs here: that sentence and nothing else, but old keys can still be removed", () => {
    const html = page(CANT_VIEW);
    expect(text(html).trim()).toBe("Voice can't run on this computer. It needs 64-bit macOS, Windows, or Linux with glibc. Text works as always.");
    expect(html).not.toContain("<button");
    expect(text(page({ ...CANT_VIEW, oldKeys: OLD_KEYS.slice(0, 1) }))).toContain("Old keys (OpenAI) are still saved. Nothing uses them. Remove");
  });

  test("an older host that says nothing of `cant` and `oldKeys`: the page opens as if there were none", () => {
    const { cant: _c, oldKeys: _o, ...old } = READY_VIEW;
    const html = page(old as SpeechView);
    expect(html).toContain("Voice is ready.");
    expect(html).not.toContain("Old keys");
  });

  test("loading and a failed read: the card stays in place, the status says why and offers Try again", () => {
    expect(renderToStaticMarkup(<VoicePage write config={{ view: undefined }} Anchor={Anchor} />)).toContain("Checking voice…");
    const html = page(undefined, { error: new Error("GET /api/speech failed (500)") });
    expect(text(html)).toContain("Couldn't load voice. GET /api/speech failed (500)");
    expect(html).toContain("Try again</button>");
    expect(html).toContain("This computer</h2>");
  });

  test("read-only: said once, and no choice can be made", () => {
    const html = page(READY_VIEW, { write: false });
    expect(text(html)).toContain("This dashboard was started read-only.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Use Female 1"|<button[^>]*aria-label="Use Female 1"[^>]*disabled=""/);
  });
});

describe("Your voice", () => {
  test("ten voices to hear and to use; the saved one is in use", () => {
    const html = page(READY_VIEW);
    expect([...html.matchAll(/data-voice="([^"]+)"/g)].map((m) => m[1])).toEqual(["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]);
    expect(html.match(/>In use</g)).toHaveLength(1);
    expect(html).not.toContain('aria-label="Use Female 2"');
    expect(html).toContain('aria-label="Use Male 5"');
  });

  test("the voices can't be read: it says so and can be tried again", () => {
    expect(text(page(READY_VIEW, { voices: { data: undefined, error: new Error("500") } }))).toContain("Couldn't get the voices. Try again");
  });

  test("live words are one switch, on unless saved off", () => {
    const live = (settings: Record<string, unknown>) => renderToStaticMarkup(<LiveWordsRow config={config(settings)} disabled={false} onConfig={noop} />);
    expect(live({})).toContain('aria-checked="true" aria-label="Show words while I speak"');
    expect(live({ "speech.livePreview": false })).toContain('aria-checked="false"');
    expect(liveWordsShown(undefined)).toBe(true);
  });
});

describe("the ⌘K search", () => {
  test("nothing under Voice is found by the name of a service", () => {
    const own = new Set(ENTRIES.filter((e) => e.section === "voice").map((e) => e.id));
    for (const q of ["OpenAI", "OpenRouter", "speech server", "monthly limit"]) expect(settingItems(q).filter((i) => own.has(i.id.split(":")[1]!) && SERVICES.test(i.label))).toEqual([]);
    for (const q of ["OpenAI", "OpenRouter"]) expect(settingItems(q).filter((i) => i.href?.startsWith("#/settings/voice"))).toEqual([]);
  });
});

describe("old keys", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
  /** Draws the line and removes; `status` answers each DELETE. */
  async function remove(keys: SpeechView["oldKeys"], status: (path: string) => number) {
    const restore = installTinyDom();
    const asked: string[] = [];
    let reads = 0;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      asked.push(`${init?.method} ${path}`);
      const code = status(path);
      return Response.json(code === 200 ? {} : { error: "The vault is locked." }, { status: code });
    }) as typeof fetch;
    const box = tinyBox();
    const root = createRoot(box);
    try {
      flushSync(() => root.render(<OldKeys keys={keys} disabled={false} onReload={() => { reads++; }} />));
      press(box, "Remove");
      for (const end = Date.now() + 1_000; !reads && Date.now() < end;) await Bun.sleep(5);
      await Bun.sleep(5);
      return { asked, reads, words: box.textContent ?? "" };
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(10);
      restore();
    }
  }

  test("none: no line; one or four: their names in one row", () => {
    expect(page({ ...READY_VIEW, oldKeys: [] })).not.toContain("voice-old-keys");
    expect(text(page({ ...READY_VIEW, oldKeys: OLD_KEYS.slice(1, 2) }))).toContain("Old keys (OpenRouter) are still saved. Nothing uses them.");
    expect(text(page({ ...READY_VIEW, oldKeys: OLD_KEYS }))).toContain("Old keys (OpenAI, OpenRouter, your own server, Groq) are still saved.");
  });

  test("one press removes them all and says Removed, with no question", async () => {
    const { asked, reads, words } = await remove(OLD_KEYS, () => 200);
    expect(asked).toEqual(OLD_KEYS.map((k) => `DELETE /api/speech/key/${k.id}`));
    expect([reads, words]).toEqual([1, "Removed."]);
  });

  test("one that can't be removed is named with the reason, the others still go", async () => {
    const { asked, words } = await remove(OLD_KEYS.slice(0, 2), (path) => (path.endsWith("/openai") ? 500 : 200));
    expect(asked).toHaveLength(2);
    expect(words).toContain("Couldn't remove OpenAI: The vault is locked.");
    expect(words).not.toContain("Removed.");
    expect(words).toEndWith("Remove");
  });
});

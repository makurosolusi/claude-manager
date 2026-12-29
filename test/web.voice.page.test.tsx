import { afterEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AbilityRows } from "../src/web/components/voice.abilities.tsx";
import { VoicePage } from "../src/web/components/voice.page.tsx";
import { TryView } from "../src/web/components/voice.step.try.tsx";
import { CheckList, StatusLine, VoiceChecks } from "../src/web/components/voice.status.tsx";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import { abilitiesOf, keyFixes } from "../src/web/lib/voice.abilities.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name" | "can">): ProviderView =>
  ({ listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
const view = (keys: boolean): SpeechView => ({
  providers: [
    p({ id: "server", name: "Speech server", can: ["speak"], speak: 0, ...(keys ? { keySaved: true, status: "ready" } : {}) }),
    p({ id: "openai", name: "OpenAI", can: ["listen"], listen: 0, keyUrl: "https://platform.openai.com/api-keys", ...(keys ? { keySaved: true, status: "ready" } : {}) }),
    p({ id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], listen: 1, speak: 1, keyUrl: "https://openrouter.ai/keys" }),
  ],
  cant: { listen: null, speak: null }, oldKeys: [], listenReady: keys, speakReady: keys, auto: true, saved: { listen: [], speak: [] },
  last: { listen: keys ? { id: "openai", at: new Date(NOW - 120_000).toISOString(), fallback: false, ms: 400 } : null, speak: null }, monthUsd: 0,
});
const noop = () => {};
const g = globalThis as unknown as { window?: { isSecureContext?: boolean; location?: { hostname?: string; port?: string } } };
const saved = { window: g.window };
afterEach(() => { g.window = saved.window; });
const Anchor = ({ id, children }: { id: string; children: ReactNode }) => <div id={`setting-${id}`}>{children}</div>;
const status = (v: SpeechView | undefined, disabled = false) => renderToStaticMarkup(<StatusLine view={v} disabled={disabled} onRetry={noop} />);
const checks = (v: SpeechView, disabled = false, checking = false) =>
  renderToStaticMarkup(<VoiceChecks view={v} disabled={disabled} checking={checking} lines={[]} now={NOW} onTest={noop} />);
/** The class list of the element carrying `attr`. */
const classOf = (html: string, attr: string) => new RegExp(`<[^>]*${attr}[^>]*class="([^"]*)"|<[^>]*class="([^"]*)"[^>]*${attr}`).exec(html)?.slice(1).find(Boolean) ?? "";

describe("Voice page", () => {
  test("the page renders its anchors in the plan's order, loading at first", () => {
    const html = renderToStaticMarkup(<VoicePage write config={{ view: undefined }} Anchor={Anchor} />);
    const at = ["voice-status", "speech-providers", "voice-try", "voice-use", "voice-abilities", "voice"].map((id) => html.indexOf(`id="setting-${id}"`));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toContain("Checking voice…");
    for (const t of ["Who listens and speaks</h2>", "Try it</h2>", "Use it</h2>", ">Spoken updates</h2>"]) expect(html).toContain(t);
  });

  test("on plain http the mic area says why and which address works, once, never the LAN address", () => {
    g.window = { isSecureContext: false, location: { hostname: "192.168.1.20", port: "5757" } };
    const html = renderToStaticMarkup(<TryView view={view(true)} write pick={{ provider: "openai", use: "listen", model: null, voice: null }} onPick={noop} state={{ data: undefined, error: undefined, loading: true }} onRetry={noop} onChoice={async () => {}} />);
    expect(html).toContain("The microphone needs a secure address");
    expect(html.match(/open http:\/\/127\.0\.0\.1:5757/g)).toHaveLength(1);
    expect(html).toContain("add it as a remote in claude-manager there (#/remotes)");
    expect(html).not.toContain("192.168.1.20");
  });

  test("the checks name the model of the last call after the provider", () => {
    const v = view(true);
    const html = checks({ ...v, last: { listen: { ...v.last.listen!, model: "whisper-large-v3-turbo" }, speak: null } });
    expect(html).toContain("OpenAI · whisper-large-v3-turbo · 0.4 s · 2 min ago");
  });

  test("the status line: one sentence, no button when all works; the checks have the facts and both buttons, 44 px on phones", () => {
    const line = status(view(true));
    expect(line).toContain('data-spot="voice-status"');
    expect(line).toContain("Voice is ready. You can talk and your managers can talk back.");
    expect(line).not.toContain("<button");
    const html = checks(view(true));
    expect(html).toContain("Hears with");
    expect(html).toContain("OpenAI · 0.4 s · 2 min ago");
    expect(html).toContain("Test everything");
    expect(html).toContain("Try the mic");
    for (const spot of ['data-spot="voice-test"', 'data-spot="voice-try-mic"']) expect(classOf(html, spot)).toContain("max-sm:min-h-11");
  });

  test("no key: one button that leads to the key, and the server's notice under the sentence; checking and read-only change the buttons", () => {
    const none = status({ ...view(false), notice: "Groq is no longer supported." });
    expect(none).toContain("Voice needs a key first.");
    expect(none).toContain("Groq is no longer supported.");
    expect(none.match(/<button/g)).toHaveLength(1);
    expect(none).toContain(">Add a key</button>");
    expect(checks(view(false))).toContain("Add a key in step 1 first.");
    expect(checks(view(true), false, true)).toContain("Checking…");
    expect(status(view(false), true)).toContain("This dashboard was started read-only.");
    expect(status(view(false), true)).not.toContain("<button");
    const ro = checks(view(true), true);
    expect(ro).toMatch(/<button[^>]*disabled=""[^>]*data-spot="voice-test"|<button[^>]*data-spot="voice-test"[^>]*disabled=""/);
  });

  test("the checklist marks each line with an icon and words, not colour alone", () => {
    const html = renderToStaticMarkup(<CheckList lines={[{ tone: "ok", text: "OpenAI: key works · 0.2 s" }, { tone: "bad", text: "OpenAI: key refused. Paste a new one." }]} />);
    expect(html).toContain("Passed: ");
    expect(html).toContain("Problem: ");
    expect(html).toContain("OpenAI: key refused. Paste a new one.");
    expect(renderToStaticMarkup(<CheckList lines={[]} />)).toBe("");
  });

  test("ability rows: badges, the Spoken updates switch and the Telegram link that is 44 px on phones; no key: no Add buttons", () => {
    const abilities = abilitiesOf(view(false), undefined, { telegramOn: false, repliesOn: 0, canRecord: true });
    const html = renderToStaticMarkup(<AbilityRows abilities={abilities} disabled={false} updates={{ on: true, onToggle: noop }} shared={keyFixes(view(false))} />);
    for (const t of ["What voice can do", "Mic in chat", "Conversation mode", "Spoken replies", "Spoken updates", "Telegram voice notes", "Needs a voice-to-text key", "Needs a key that speaks", "Telegram is off"]) expect(html).toContain(t);
    expect(html).toContain('href="#/settings/notifications?focus=telegram"');
    expect(html).toContain('role="switch" aria-checked="true" aria-label="Spoken updates"');
    expect(html).toContain("Add a key in step 1 to start");
    expect(html).not.toMatch(/<button[^>]*>Add a/);
    expect(html).toMatch(/<a href="#\/settings\/notifications\?focus=telegram" class="[^"]*max-sm:min-h-11/);
  });

  test("a missing key that speaks is offered once under the list, 44 px on phones", () => {
    const listenOnly: SpeechView = { ...view(true), speakReady: false };
    const abilities = abilitiesOf(listenOnly, undefined, { telegramOn: true, repliesOn: 0, canRecord: true });
    const html = renderToStaticMarkup(<AbilityRows abilities={abilities} disabled={false} updates={null} shared={keyFixes(listenOnly)} />);
    expect(html.match(/Add a key that speaks/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*class="[^"]*max-sm:min-h-11[^"]*"[^>]*>Add a key that speaks<\/button>/);
  });
});

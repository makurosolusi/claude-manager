import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveWordsRow } from "../src/web/components/live.preview.row.tsx";
import { VoiceBody } from "../src/web/components/voice.page.tsx";
import type { SpeechView } from "../src/web/lib/speech.client.ts";
import { deafView, failed, fetching, hereView, KEYLESS, LISTEN_BYTES, missing, NO_SPACE, ready, SPEAK_BYTES } from "./fixtures/speech/here.fixture.ts";
import { patched, VIEW } from "./fixtures/speech/voice.page.fixture.ts";

const noop = () => {};
const Anchor = ({ id, children }: { id: string; children: ReactNode }) => <div id={`setting-${id}`}>{children}</div>;
const config = (settings: Record<string, unknown>) => ({ etag: "1", local: true, settings: Object.entries(settings).map(([key, value]) => ({ key, value })) }) as never;
const LIVE_LOCAL = config({ "speech.live": "local", "speech.livePreview": true });
const page = (view: SpeechView) => renderToStaticMarkup(
  <VoiceBody write config={LIVE_LOCAL} Anchor={Anchor} speech={{ view, error: undefined }} voice={{ view: undefined, error: undefined }} tick={0} now={0} checking={false} lines={[]} message={null}
    telegram={{ on: true, setUp: true }} repliesOn={0} browser={{ on: false, blocked: false, set: noop }} onTest={noop} onReload={noop} onView={noop} onConfig={noop} onChoice={async () => {}} onSet={noop} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");
const panel = (html: string) => html.slice(html.indexOf('data-spot="speech-local"'), html.indexOf('data-spot="speech-openrouter"'));
const row = (html: string, role: string) => { const at = html.indexOf(`data-files="${role}"`); return html.slice(at, role === "listen" ? html.indexOf('data-files="speak"') : html.indexOf('aria-live="polite"', at)); };
/** Every sentence that makes a key a condition. */
const DEMANDS = /needs? a key|no keys? yet|add a key in step 1|add an? \w+( or \w+)? key|needs a voice-to-text key|needs an \w+ key/i;
/** The page without the tabs of the services, where a key is naturally asked for its own service. */
const outsideServices = (html: string) => text(html.slice(0, html.indexOf('data-spot="speech-openrouter"')) + html.slice(html.indexOf('id="setting-voice-try"')));

describe("Settings › Voice with this computer", () => {
  test("no keys, files ready or not: no sentence makes a key a condition", () => {
    const states = [[ready(LISTEN_BYTES), ready(SPEAK_BYTES)], [missing(LISTEN_BYTES), missing(SPEAK_BYTES)], [fetching(12_000_000, LISTEN_BYTES), missing(SPEAK_BYTES)], [failed(LISTEN_BYTES), missing(SPEAK_BYTES)]] as const;
    for (const [l, s] of states) expect(DEMANDS.exec(outsideServices(page(hereView(l, s))))?.[0]).toBeUndefined();
    expect(outsideServices(page(KEYLESS))).toMatch(DEMANDS); // the pattern does catch today's page
  });

  test("step 1: its title and hint, four tabs with this computer first and open, two in a row on a phone", () => {
    const html = page(hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES)));
    expect(html).toContain("Who listens and speaks</h2>");
    expect(html).toContain("This computer does both, free and without a key. A service is optional.");
    expect([...html.matchAll(/role="tab"[^>]*>\s*<span[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["This computer", "OpenRouter", "OpenAI", "Custom"]);
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*><span[^>]*>This computer</);
    expect(html).toMatch(/role="tablist"[^>]*grid-cols-2 sm:grid-cols-4/);
    expect(panel(html)).not.toMatch(/type="password"|go only to this address/);
    expect(panel(html)).toContain("In use for listening and speaking.");
    expect(panel(html)).not.toContain("Use this computer</button>");
  });

  test("each role has its own state, progress and button", () => {
    const html = panel(page(hereView(ready(LISTEN_BYTES), fetching(60_000_000, SPEAK_BYTES))));
    expect(row(html, "listen")).toContain("Ready · 34 MB");
    expect(row(html, "listen")).not.toContain("progressbar");
    expect(row(html, "speak")).toContain("Getting its files · 60 of 156 MB");
    expect(row(html, "speak")).toMatch(/role="progressbar" aria-valuemin="0" aria-valuemax="156" aria-valuenow="60" aria-label="Speaking files"/);
    const none = panel(page(hereView(missing(LISTEN_BYTES), failed(SPEAK_BYTES))));
    expect(row(none, "listen")).toContain("Get it now</button>");
    expect(row(none, "speak")).toContain(NO_SPACE);
    expect(row(none, "speak")).toContain("Try again</button>");
  });

  test("its voices' terms are one closed fold, each with its project", () => {
    const html = panel(page(hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES))));
    expect(html).toMatch(/<details class="group\/about"><summary/);
    expect(html).toContain("What these voices hear and read aloud stays on this computer.");
    for (const [name, terms] of [["TinyASR", "GPL-3.0-or-later"], ["Supertonic 3", "OpenRAIL-M"], ["sherpa-onnx", "Apache-2.0"], ["mediabunny", "MPL-2.0"], ["opus-decoder", "MIT"]]) {
      expect(html).toMatch(new RegExp(`<a href="https://[^"]+"[^>]*>${name}</a>[^<]*${terms}`));
    }
  });

  test("a service that goes first is said to be used, and one press is offered", () => {
    const v = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES), VIEW, "openrouter");
    const html = page(v);
    expect(panel(html)).toContain("Use this computer</button>");
    expect(panel(html)).not.toContain("In use for");
    expect(text(html.slice(html.indexOf('id="setting-voice-use"')))).toContain("OpenRouter");
    expect(text(html)).toContain("Voice is ready. You can talk and your managers can talk back.");
  });

  const saved = (v: SpeechView, listen: "openrouter" | "openai" | "local" | null, speak: "openrouter" | "local" | null): SpeechView =>
    ({ ...v, choice: { listen: { ...v.choice!.listen, primary: listen }, speak: { ...v.choice!.speak, primary: speak } } });
  const both = () => hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES));

  test.each([["both roles", "openrouter", "openrouter"], ["speaking only", null, "openrouter"]] as const)("a saved service without a key (%s): in use, and the button under it", (_name, listen, speak) => {
    const html = panel(page(saved(both(), listen, speak)));
    expect(html).toContain("In use for listening");
    expect(html.indexOf("In use for")).toBeLessThan(html.indexOf("Use this computer</button>"));
  });

  const inUseLine = (v: SpeechView) => /In use for[^<]*/.exec(panel(page(v)))?.[0];

  test("both roles saved on a service without a key: until it has its key", () => {
    expect(inUseLine(saved(both(), "openrouter", "openrouter"))).toBe("In use for listening and speaking until OpenRouter has its key.");
  });

  test("only speaking saved on a service without a key: listening is plain, speaking until then", () => {
    expect(inUseLine(saved(both(), null, "openrouter"))).toBe("In use for listening. Speaking too, until OpenRouter has its key.");
  });

  test("a different keyless service for each role: both are named", () => {
    expect(inUseLine(saved(both(), "openai", "openrouter"))).toBe("In use for listening and speaking until OpenAI and OpenRouter have their keys.");
  });

  test.each([["Automatic", null], ["saved", "local"]] as const)("this computer %s: the plain line", (_name, primary) => {
    expect(inUseLine(saved(both(), primary, primary))).toBe("In use for listening and speaking.");
  });

  test("a saved service with a key that does not answer is said so", () => {
    const v = patched("openrouter", { status: "down" }, hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES), VIEW, "openrouter"));
    const down = { ...v, providers: v.providers.map((p) => (p.id === "openrouter" ? { ...p, listen: 1, speak: 1 } : p.id === "local" ? { ...p, listen: 0, speak: 0 } : p)) };
    expect(inUseLine(down)).toBe("In use for listening and speaking while OpenRouter does not answer.");
  });

  test.each([["Automatic", null], ["saved", "local"]] as const)("already this computer (%s): no button", (_name, primary) => {
    expect(panel(page(saved(both(), primary, primary)))).not.toContain("Use this computer</button>");
  });

  test("nothing of a set here yet: it says starting and the bar measures nothing", () => {
    const html = row(panel(page(hereView(ready(LISTEN_BYTES), fetching(0, SPEAK_BYTES)))), "speak");
    expect(html).toContain("Getting its files · starting");
    expect(html).toContain("motion-safe:animate-pulse");
    expect(html).not.toContain("aria-valuenow");
  });

  /** What stands under the two file rows: who is in use, who is only the first choice. */
  const under = (view: SpeechView) => { const html = panel(page(view)); return html.slice(html.indexOf('aria-live="polite"'), html.indexOf("<details")); };

  test("files ready: in use for both, with the check", () => {
    const html = under(hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES)));
    expect(text(html)).toContain("In use for listening and speaking.");
    expect(html).toContain("text-tone-success-fg");
    expect(html).not.toContain("First choice");
  });

  test("one set still coming: only the other role is in use", () => {
    const html = under(hereView(ready(LISTEN_BYTES), fetching(60_000_000, SPEAK_BYTES)));
    expect(text(html)).toContain("In use for listening.");
    expect(html).toContain("text-tone-success-fg");
    expect(html).toContain('<p class="text-sm text-muted-foreground">First choice for speaking.</p>');
    expect(html.indexOf("In use for")).toBeLessThan(html.indexOf("First choice"));
  });

  test.each([["missing", missing(LISTEN_BYTES)], ["failed", failed(LISTEN_BYTES)]] as const)("no files (listening %s): first choice only, no check", (_state, listen) => {
    const html = under(hereView(listen, missing(SPEAK_BYTES)));
    expect(html).toContain('<p class="text-sm text-muted-foreground">First choice for listening and speaking.</p>');
    expect(html).not.toContain("In use for");
    expect(html).not.toContain("text-tone-success-fg");
  });

  test("a service first for both: neither line", () => {
    const html = under(hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES), VIEW, "openrouter"));
    expect(html).not.toContain("In use for");
    expect(html).not.toContain("First choice");
  });

  test("a language it can't hear: listening is not claimed, and a key is offered there", () => {
    const html = page(deafView());
    expect(row(panel(html), "listen")).toContain("Not in your language. It hears Indonesian, Malay, English, Spanish, Italian and Portuguese.");
    expect(row(panel(html), "listen")).toContain("Add a key that listens</button>");
    expect(row(panel(html), "listen")).not.toContain("Get it now");
    expect(panel(html)).toContain("In use for speaking.");
    expect(panel(html)).not.toContain("First choice");
    expect(html).not.toContain("This computer does both");
  });

  test("where it can't run, step 1 reads as before", () => {
    const html = page(VIEW);
    expect(html).toContain("Connect a provider</h2>");
    expect(html).toContain("One is enough to start.");
    expect(html).toMatch(/role="tablist"[^>]*grid-cols-3/);
    expect(html).not.toContain("This computer");
  });

  test("a refused key opens its own tab", () => {
    const html = page(patched("openai", { status: "refused" }, hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES), VIEW)));
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*><span[^>]*>OpenAI</);
  });
});

describe("Live words with this computer", () => {
  const live = (view: SpeechView, settings: Record<string, unknown> = { "speech.live": "local" }) => renderToStaticMarkup(
    <LiveWordsRow config={config(settings)} view={view} disabled={false} onConfig={noop} onView={noop} onSaved={noop} />);
  const labels = (html: string) => [...html.matchAll(/type="radio"[^>]*\/>([^<]+)</g)].map((m) => m[1]);
  const checked = (html: string) => /checked=""\/>([^<]+)</.exec(html)?.[1];

  test("it is the first choice, and the line names who writes until its files are here", () => {
    const html = live(hereView(fetching(12_000_000, LISTEN_BYTES), ready(SPEAK_BYTES)));
    expect(labels(html)[0]).toBe("This computer (free)");
    expect(checked(html)).toBe("This computer (free)");
    expect(html).toContain("Your browser writes them until this computer is ready (12 of 34 MB).");
    expect(live(hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES)))).toContain("This computer writes them, free");
  });
  test("where it can't hear, it is no choice and the browser writes", () => {
    for (const v of [deafView(), VIEW]) {
      const html = live(v);
      expect(html).not.toContain("This computer (free)");
      expect(checked(html)).toBe("This browser (free)");
    }
  });
});

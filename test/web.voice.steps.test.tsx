import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveWordsRow, liveWrites } from "../src/web/components/live.preview.row.tsx";
import { ListenView, NowFirst } from "../src/web/components/speech.role.tsx";
import { SpeakView } from "../src/web/components/speech.speak.tsx";
import { VoiceBody } from "../src/web/components/voice.page.tsx";
import { firstTab, tabWords } from "../src/web/components/voice.step.connect.tsx";
import { firstTry, TryView } from "../src/web/components/voice.step.try.tsx";
import { fallbackLine } from "../src/web/components/voice.step.use.tsx";
import { ENTRIES } from "../src/web/lib/settings.registry.ts";
import type { SpeechView } from "../src/web/lib/speech.client.ts";
import {
  answerFor, fitsLang, isRetiring, OPENAI_SPEAK_END, pickTry, RETIRING_NOTE, tryPriceWords, tryTarget, tryUsd, type ProviderModelsAnswer, type SpeechModel, type TryPick,
} from "../src/web/lib/speech.models.client.ts";
import { listenAnswer, OPENAI_STT, OPENAI_TTS, patched, ROUTER_STT, ROUTER_TTS, speakAnswer, VIEW, viewWith } from "./fixtures/speech/voice.page.fixture.ts";

const noop = () => {};
const run = async () => {};
const ready = <T,>(data: T) => ({ data, error: undefined, loading: false });
type Role = "listen" | "speak";
type Id = "openai" | "openrouter" | "server";
const MODELS: Record<Role, Partial<Record<Id, SpeechModel>>> = { listen: { openai: OPENAI_STT, openrouter: ROUTER_STT }, speak: { openai: OPENAI_TTS, openrouter: ROUTER_TTS } };
/** What GET /api/speech/models?provider=&use= answers. */
const answer = (provider: Id, use: Role): ProviderModelsAnswer => {
  const m = MODELS[use][provider];
  return { provider, use, lang: "id", models: m ? [m] : [], list: { id: provider, state: "ok", fetchedAt: null }, pick: m ? { id: provider, model: m.id, ...(m.voices[0] ? { voice: m.voices[0].id } : {}) } : null, primary: null };
};
const tryView = (pick: TryPick, data: ProviderModelsAnswer | undefined, view: SpeechView = VIEW, error?: Error) => renderToStaticMarkup(
  <TryView view={view} write pick={pick} onPick={noop} state={{ data: answerFor(data, pick.provider, pick.use), error, loading: false }} onRetry={noop} onChoice={run} />);
const use = (role: Role, view: SpeechView, using: "openai" | "openrouter" = "openrouter") => renderToStaticMarkup(role === "listen"
  ? <ListenView view={view} write now={0} onChoice={run} onRefresh={noop} models={ready(listenAnswer(using))} />
  : <SpeakView view={view} write now={0} onChoice={run} onRefresh={noop} models={ready(speakAnswer(using))} />);
/** The opened part of a row, without its summary line (which says who is used now). */
const opened = (html: string) => html.slice(html.indexOf("</summary>"));

// The owner's bug, reported twice: after changing the provider the model list stayed the old one's, for listening and speaking.
describe("changing the provider changes every list under it", () => {
  for (const role of ["listen", "speak"] as const) {
    const [mine, theirs] = [MODELS[role].openai!, MODELS[role].openrouter!];

    test(`Try, ${role}: OpenRouter → OpenAI shows only OpenAI's models, also while the old answer is still there`, () => {
      const before: TryPick = { provider: "openrouter", use: role, model: theirs.id, voice: theirs.voices[0]?.id ?? null };
      expect(tryView(before, answer("openrouter", role))).toContain(theirs.name);
      const after = pickTry(before, { provider: "openai" });
      expect(after).toEqual({ provider: "openai", use: role, model: null, voice: null });
      const late = tryView(after, answer("openrouter", role)); // OpenAI's answer has not come yet
      expect(late).not.toContain(theirs.name);
      expect(late).toContain("Getting OpenAI&#x27;s models…");
      const html = tryView(after, answer("openai", role));
      expect(html).toContain(`value="${mine.id}"`);
      expect(html).not.toContain(theirs.name);
      // Even an answer that mixes providers gives only the one looked at.
      expect(tryTarget({ ...answer("openai", role), models: [theirs, mine] }, after).models.map((m) => m.id)).toEqual([mine.id]);
    });

    test(`Use, ${role}: choosing OpenAI lists only OpenAI's, choosing OpenRouter only its own, Automatic both`, () => {
      // OpenRouter is still the one in use in the answer: the list must follow the choice, not the answer.
      const openai = opened(use(role, viewWith({ [role]: "openai" })));
      const list = openai.slice(openai.indexOf(`data-spot="speech-model-${role}"`));
      expect(list).toContain(mine.name);
      expect(list).not.toContain(theirs.name);
      const router = opened(use(role, viewWith({ [role]: "openrouter" })));
      expect(router).toContain(theirs.name);
      expect(router).not.toContain(mine.name);
      const auto = opened(use(role, viewWith({})));
      for (const m of [mine, theirs]) expect(auto).toContain(m.name);
      // One source: the checked radio is SpeechChoice.primary.
      expect(openai).toMatch(/checked=""\/>OpenAI</);
      expect(auto).toMatch(/checked=""\/>Automatic</);
    });
  }

  test("a chosen provider that is not the one used says why, in the closed line", () => {
    const closed = (html: string) => html.slice(0, html.indexOf("</summary>"));
    const refused = closed(use("speak", patched("openai", { status: "refused" }, viewWith({ speak: "openai" }))));
    expect(refused).toContain("OpenRouter · MAI Voice · Harper (female) · ≈ $0.81 per hour of speech");
    expect(refused).toContain("You chose OpenAI, but it refused its key: paste a new one in step 1. OpenRouter speaks until then.");
    expect(closed(use("listen", viewWith({ listen: "server" })))).toContain("You chose Custom, but it has no key yet: add one in step 1. OpenRouter listens until then.");
    expect(closed(use("listen", viewWith({ listen: "openai" }), "openai"))).not.toContain("You chose");
  });
});

describe("step 2 Try", () => {
  const pick = (over: Partial<TryPick> = {}): TryPick => ({ provider: "openai", use: "listen", model: null, voice: null, ...over });

  test("starts with listening and the owner's provider, else the first usable one in the tabs' order", () => {
    expect(firstTry(VIEW)).toEqual(pick({ provider: "openrouter" }));
    expect(firstTry(viewWith({ listen: "openai" })).provider).toBe("openai");
  });

  test("the price stands before the button; Use this is a separate button that says what it will do", () => {
    const html = tryView(pick(), answer("openai", "listen"));
    expect(html).toContain("≈ $0.0004 for this try · $0.27 per hour of audio");
    expect(html.indexOf("for this try")).toBeLessThan(html.indexOf("Record 5 seconds"));
    expect(html).toContain("Trying changes nothing.");
    expect(html).toMatch(/Like it\? Make OpenAI · gpt-transcribe your choice for listening\..*Use this<\/button>/s);
    const chosen: SpeechView = { ...VIEW, choice: { ...VIEW.choice!, listen: { primary: "openai", models: { openai: OPENAI_STT.id }, voices: {} } } };
    const now = tryView(pick(), answer("openai", "listen"), chosen);
    expect(now).toContain("This is your choice for listening.");
    expect(now).not.toContain(">Use this<");
  });

  test("speaking: voices carry their gender, the last voice is kept only for its own model", () => {
    const html = tryView(pick({ provider: "openrouter", use: "speak" }), answer("openrouter", "speak"));
    expect(html).toContain("Harper · Female · Bright · Indonesian");
    expect(html).toContain("Ardi · Male · Indonesian");
    expect(html).toContain("Speech to text (listens to you)");
    expect(html).toContain("Text to speech (speaks to you)");
    expect(pickTry(pick({ use: "speak", model: "a", voice: "v" }), { model: "b" })).toEqual(pick({ use: "speak", model: "b" }));
    expect(pickTry(pick({ use: "speak", model: "a", voice: "v" }), { voice: "w" }).voice).toBe("w");
  });

  test("OpenAI's read-aloud models carry one warning with the day they stop; nothing else does", () => {
    expect(RETIRING_NOTE).toContain("6 January 2027");
    expect(OPENAI_SPEAK_END).toBe("2027-01-06");
    expect(tryView(pick({ use: "speak" }), answer("openai", "speak")).split(RETIRING_NOTE)).toHaveLength(2);
    expect(tryView(pick({ provider: "openrouter", use: "speak" }), answer("openrouter", "speak"))).not.toContain(RETIRING_NOTE);
    expect(["tts-1", "tts-1-hd", "gpt-4o-mini-tts", "gpt-4o-mini-tts-2025-12-15"].map((id) => isRetiring({ provider: "openai", id }))).toEqual([true, true, true, true]);
    expect([isRetiring({ provider: "openai", id: "gpt-realtime" }), isRetiring({ provider: "server", id: "tts-1" })]).toEqual([false, false]);
    // In Use: on the closed line when it speaks now, else once above the voices.
    for (const html of [use("speak", viewWith({ speak: "openai" }), "openai"), use("speak", viewWith({ speak: "openai" }))]) expect(html.split(RETIRING_NOTE)).toHaveLength(2);
    expect(use("speak", viewWith({ speak: "openrouter" }))).not.toContain(RETIRING_NOTE);
  });

  test("Realtime is a trial with OpenAI, asks for a key without one, and says who has none", () => {
    const real = tryView(pick({ use: "realtime" }), { ...answer("openai", "listen"), use: "realtime", models: [], pick: null });
    expect(real).toContain("This is only a trial of the voice.");
    expect(real).toContain("Check 20 sentences</button>");
    expect(real).not.toContain("coming later");
    expect(real).not.toContain("Use this</button>");
    const noKey = tryView(pick({ use: "realtime" }), undefined, patched("openai", { keySaved: false, status: "needs-key" }));
    expect(noKey).toContain("Add an OpenAI key in step 1 to try its realtime voice.");
    expect(noKey.match(/<button/g)).toHaveLength(1);
    expect(noKey).toContain("Add key</button>");
    const router = tryView(pick({ use: "realtime", provider: "openrouter" }), undefined);
    expect(router).toContain("OpenRouter has no realtime voice.");
    expect(router).not.toContain("<button");
  });

  test("Live says what is listed and leads to the Live words row", () => {
    const live: ProviderModelsAnswer = { ...answer("openai", "listen"), use: "live", models: [{ ...OPENAI_STT, id: "gpt-live-transcribe", name: "gpt-live-transcribe", role: null }], pick: null };
    const html = tryView(pick({ use: "live" }), live);
    expect(html).toContain("OpenAI lists 1 of these: gpt-live-transcribe.");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain("Open Live words</button>");
  });

  test("Realtime on Custom: the model by name, where it is asked and at what price it counts; none listed says what to do", () => {
    const open: SpeechView = { ...VIEW, custom: { ...VIEW.custom!, open: true } };
    const realtime = (...ids: string[]): ProviderModelsAnswer => ({ ...answer("server", "listen"), use: "realtime", pick: null,
      models: ids.map((id) => ({ ...OPENAI_STT, id, name: id, provider: "server" as const, role: null, price: null, uses: ["realtime" as const] })) });
    const show = (...ids: string[]) => tryView(pick({ provider: "server", use: "realtime" }), realtime(...ids), open);
    const html = show("openai/gpt-realtime-2.1");
    expect(html).toContain(`openai/gpt-realtime-2.1 on your server (${VIEW.custom!.baseUrl})`);
    expect(html).toContain("counted at OpenAI&#x27;s price. Your server may charge something else.");
    expect(html).toContain("Read it aloud</button>");
    expect(show()).toContain("Your server lists no realtime model. If you use a proxy, turn one on there");
    expect(show("gpt-live-1.2")).toContain("claude-manager has no price to count for it");
    for (const h of [show(), show("gpt-live-1.2")]) expect(h).not.toContain("Read it aloud");
    expect(tryView(pick({ provider: "openrouter", use: "realtime" }), undefined)).toContain("OpenRouter has no realtime voice. Pick OpenAI to try one.");
  });

  test("no key: a way to add one and no dead try buttons; a failed list offers Try again; a silent Custom list lets a name be typed", () => {
    const noKey = tryView(pick(), answer("openai", "listen"), patched("openai", { keySaved: false, status: "needs-key" }));
    expect(noKey).toContain("Add an OpenAI key in step 1 to try its models.");
    expect(noKey).not.toContain("Record 5 seconds");
    expect(tryView(pick(), undefined, VIEW, new Error("500"))).toContain("Try again</button>");
    const open: SpeechView = { ...VIEW, custom: { ...VIEW.custom!, open: true } };
    const typed = tryView(pick({ provider: "server", use: "speak", model: "my-tts", voice: "ana" }), { ...answer("server", "speak"), pick: null }, open);
    expect(typed).toContain('value="my-tts"');
    expect(typed).toContain('value="ana"');
    expect(typed).toMatch(/<button(?![^>]*disabled="")[^>]*>.*?Play<\/button>/s);
  });

  test("tryUsd: the least billed seconds count, characters by the million, unknown stays unknown", () => {
    expect(tryUsd({ price: { usd: 0.36, unit: "audio-hour", minSeconds: 10 } }, 5)).toBeCloseTo(0.001);
    expect(tryUsd({ price: { usd: 15, unit: "mchar" } }, 100)).toBeCloseTo(0.0015);
    expect(tryUsd({ price: { usd: 12, unit: "mtoken-audio" } }, 100)).toBeNull();
    expect(tryPriceWords({ price: null }, 5)).toBe("Price not listed");
    expect(tryPriceWords({ price: { usd: 0, unit: "mchar" } }, 5)).toBe("Free");
    expect(fitsLang({ ...ROUTER_TTS, languages: ["en"], voices: [] }, "id")).toBe(false);
  });
});

describe("step 3 Live words", () => {
  const config = (settings: Record<string, unknown>) => ({ etag: "1", local: true, settings: Object.entries(settings).map(([key, value]) => ({ key, value })) }) as never;
  const row = (settings: Record<string, unknown>, live: Partial<NonNullable<SpeechView["live"]>> = {}, view: SpeechView = VIEW) => renderToStaticMarkup(
    <LiveWordsRow config={config(settings)} view={{ ...view, live: { source: "browser", chosen: "local", usedUsd: 0, capUsd: 10, reached: false, seconds: 0, ...live } }} disabled={false} onConfig={noop} onView={noop} onSaved={noop} />);
  const checked = (html: string) => /checked=""\/>([^<]+)</.exec(html)?.[1];

  test("one choice over the two settings, so they never contradict each other", () => {
    expect(checked(row({}))).toBe("This browser (free)");
    expect(checked(row({ "speech.live": "openai" }))).toBe("OpenAI (paid, about $0.017 a minute of speech)");
    expect(checked(row({ "speech.live": "openai", "speech.livePreview": false }))).toBe("Nobody");
    expect(liveWrites("openai", "browser")).toEqual([["speech.live", "openai"]]);
    expect(liveWrites("openai", "off")).toEqual([["speech.live", "openai"], ["speech.livePreview", true]]);
    expect(liveWrites("off", "openai")).toEqual([["speech.livePreview", false]]);
  });

  test("the limit shows only with OpenAI chosen or something spent; reached is said on the closed line", () => {
    expect(row({})).not.toContain("Monthly limit");
    expect(row({}, { usedUsd: 0.4 })).toContain("$0.40 of $10.00 used this month");
    expect(row({ "speech.live": "openai" })).toContain("$0.00 of $10.00 used this month");
    const full = row({ "speech.live": "openai" }, { usedUsd: 10, reached: true });
    expect(full.slice(0, full.indexOf("</summary>"))).toContain("This month&#x27;s limit is reached: OpenAI stops until next month, or until you raise it.");
    for (const html of [row({}), full]) expect(html).toContain('data-spot="speech-live-cap"'); // the link lands either way
  });

  test("the owner's own server is a choice only with the model it lists; it says by name what and where, and shares the limit", () => {
    const own = (state: ProviderModelsAnswer["list"]["state"], ...ids: string[]) => ready<ProviderModelsAnswer>({ provider: "server", use: "live", lang: "id", list: { id: "server", state, fetchedAt: null }, pick: null, primary: null,
      models: ids.map((id) => ({ ...OPENAI_STT, id, name: id, provider: "server" as const, role: null, price: null, countedAt: { usd: 1.02, unit: "audio-hour" as const }, uses: ["live" as const] })) });
    const show = (settings: Record<string, unknown>, o: ReturnType<typeof own>, live: Partial<NonNullable<SpeechView["live"]>> = {}) => renderToStaticMarkup(
      <LiveWordsRow config={config(settings)} view={{ ...VIEW, live: { source: "browser", chosen: "local", usedUsd: 0, capUsd: 10, reached: false, seconds: 0, ...live } }} disabled={false} onConfig={noop} onView={noop} onSaved={noop} own={o} />);
    const label = "Your server, gpt-live-transcribe (counted at OpenAI&#x27;s price, about $0.017 a minute of speech)";
    const offered = show({}, own("ok", "gpt-transcribe", "gpt-live-transcribe"));
    expect(offered).toContain(label);
    expect(checked(offered)).toBe("This browser (free)"); // nothing turns on by itself
    expect(show({}, own("ok", "gpt-transcribe"))).not.toContain("Your server");
    const chosen = show({ "speech.live": "server" }, own("ok", "gpt-live-transcribe"), { usedUsd: 10, reached: true });
    expect(checked(chosen)).toBe(label);
    expect(chosen).toContain(`Your speech goes to your server at ${VIEW.custom!.baseUrl} while you talk`);
    expect(chosen).toContain("$10.00 of $10.00 used this month");
    expect(chosen).toContain("This month&#x27;s limit is reached: your server stops until next month");
    const gone = show({ "speech.live": "server" }, own("ok"));
    expect(checked(gone)).toBe("Your server");
    expect(gone.slice(0, gone.indexOf("</summary>"))).toContain("Your server lists no model for live words.");
    expect(show({ "speech.live": "server" }, own("needs-key"))).toContain("Your server has no key yet: add one in step 1.");
    expect(liveWrites("server", "off")).toEqual([["speech.live", "server"], ["speech.livePreview", true]]);
  });

  test("OpenAI without its key says so and leads to step 1", () => {
    const html = row({ "speech.live": "openai" }, {}, patched("openai", { keySaved: false, status: "needs-key" }));
    expect(html).toContain("OpenAI needs its key first: add one in step 1, then choose it here.");
    expect(html).toContain(">Add key</button>");
  });
});

test("a pick that puts its provider first says so, with a way back", () => {
  const html = renderToStaticMarkup(<NowFirst role="listen" name="OpenAI" disabled={false} onBack={noop} />);
  expect(html).toContain("OpenAI now listens first.");
  expect(html).toContain("Back to Automatic</button>");
});

/** Focus links were off screen on a phone when their target was a whole open row: a target is its first control or heading. */
test("the tall rows are not focus targets themselves", () => {
  expect(use("listen", VIEW)).toMatch(/data-spot="speech-listen"><div[^>]*><span[^>]*>Provider</);
  expect(use("speak", VIEW)).toMatch(/data-spot="speech-speak"><div[^>]*><span[^>]*>Provider</);
  expect(use("listen", VIEW)).toMatch(/data-spot="speech-model-listen">Models and prices</);
  expect(use("speak", VIEW)).toMatch(/data-spot="speech-model-speak">Voices and prices</);
});

describe("the page", () => {
  const Anchor = ({ id, children }: { id: string; children: ReactNode }) => <div id={`setting-${id}`}>{children}</div>;
  const voice = { settings: { enabled: true, where: "auto", awayMin: 5, maxPerHour: 6, whenPresent: false, baseUrl: "", model: "m", voice: "F1", lang: null }, status: { running: true, timing: [{ ownerAt: 1, firstDeltaAt: 500, firstClipSentAt: 900 }] } } as never;
  const page = (view: SpeechView | undefined, over: { write?: boolean; error?: Error } = {}) => renderToStaticMarkup(
    <VoiceBody write={over.write ?? true} config={undefined} Anchor={Anchor} speech={{ view, error: over.error }} voice={{ view: voice, error: undefined }} tick={0} now={0} checking={false} lines={[]} message={null}
      telegram={{ on: true, setUp: true }} repliesOn={0} browser={{ on: false, blocked: false, set: noop }} onTest={noop} onReload={noop} onView={noop} onConfig={noop} onChoice={run} onSet={noop} />);
  const at = (html: string, id: string) => Math.max(html.indexOf(`data-spot="${id}"`), html.indexOf(`id="setting-${id}"`));

  test("status, 1 Connect, 2 Try, 3 Use, then one closed fold with everything else of the old page", () => {
    const html = page(VIEW);
    const order = ["voice-status-line", "Connect a provider</h2>", ">Try it</h2>", ">Use it</h2>", "More voice settings"].map((s) => html.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).not.toMatch(/<details[^>]* open/);
    const more = html.slice(order[4]);
    for (const t of ["Test everything", "Try the mic", "Talk-over test", "Hears with", "What voice can do", "Sound cues", "Interrupt by talking", "End conversation when I leave the tab", "Subtitles", "Companion", "Spoken updates", "Response speed"]) expect(more).toContain(t);
  });

  test("every ⌘K row and every old focus id has its control on the page, in a native fold or a provider's tab", () => {
    const html = page(VIEW);
    const ids = ENTRIES.filter((e) => e.section === "voice").flatMap((e) => [e.id, ...(e.spots ?? []).map((s) => s.id)]);
    expect(ids.length).toBeGreaterThan(20);
    for (const id of [...ids, "voice-key", "voice-server", "voice-enabled", "voice-browser", "voice-abilities", "voice-speed", "voice-talkover", "voice-ability-mic", "speech-listen", "speech-speak"]) expect({ id, found: at(html, id) > 0 }).toEqual({ id, found: true });
    // Custom's key and address sit in its panel, which a link opens (voice.step.connect.tsx).
    const custom = html.slice(html.indexOf('data-provider="server"'), html.indexOf('id="setting-voice-try"'));
    for (const id of ["speech-server", "voice-key", "voice-server"]) expect(custom).toContain(`data-spot="${id}"`);
    expect(html).toMatch(/hidden="" data-provider="server"/);
  });

  test("the old Groq key gets one quiet line; without one there is none", () => {
    const html = page({ ...VIEW, retired: { id: "groq", name: "Groq" }, notice: "Groq is no longer supported. Add an OpenAI or OpenRouter key." });
    expect(html).toContain("Your old Groq key is still saved here. Nothing uses it any more.");
    expect(html).toContain("Remove the Groq key</button>");
    expect(html).toContain("Groq is no longer supported. Add an OpenAI or OpenRouter key.");
    expect(page(VIEW)).not.toContain("Groq");
  });

  test("loading and a failed read: the steps stay in place, the status says why and offers Try again", () => {
    expect(page(undefined)).toContain("Checking voice…");
    const failed = page(undefined, { error: new Error("GET /api/speech failed (500)") });
    expect(failed).toContain("Couldn&#x27;t load voice. GET /api/speech failed (500)");
    expect(failed).toContain("Try again</button>");
    expect(failed).not.toContain("Checking voice…");
  });

  test("tabs: the providers in one fixed order with a short state; the one that needs a look opens first", () => {
    const tabs = [...page(VIEW).matchAll(/role="tab" aria-selected="(true|false)"[^>]*>.*?font-(?:medium|semibold)[^>]*>([^<]+)</g)].map((m) => [m[2], m[1]]);
    expect(tabs).toEqual([["OpenRouter", "true"], ["OpenAI", "false"], ["Custom", "false"]]);
    expect(firstTab(patched("openai", { status: "refused" }))).toBe("openai");
    expect(tabWords(VIEW.providers[1]!, 0, false)).toEqual({ tone: "neutral", text: "No key" });
    expect(tabWords({ ...VIEW.providers[0]!, status: "limit", until: "2026-12-21T14:30:00" }, 0, false).text).toBe("At its limit");
  });

  test("the fallback line names one order when listening and speaking share it", () => {
    expect(fallbackLine(VIEW)).toBe("OpenAI → OpenRouter");
    expect(fallbackLine(patched("openai", { speak: 2 }))).toBe("Listening: OpenAI → OpenRouter. Speaking: OpenRouter → OpenAI.");
  });
});

import { describe, expect, test } from "bun:test";
import { beforeHere } from "../src/web/components/speech.here.tsx";
import { firstTab, tabWords } from "../src/web/components/voice.step.connect.tsx";
import type { ConfigView } from "../src/web/lib/settings.client.ts";
import type { ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import { filesComing, filesLine, watchFiles, type FilesWatch } from "../src/web/lib/speech.here.ts";
import { abilitiesOf, heroFix, heroLine, keyFixes, LISTEN_KEY_SPOT } from "../src/web/lib/voice.abilities.ts";
import { deafView, fetching, hereView, LOCAL_ID, missing, ready, failed, LISTEN_BYTES, NO_SPACE, SPEAK_BYTES } from "./fixtures/speech/here.fixture.ts";
import { patched, VIEW } from "./fixtures/speech/voice.page.fixture.ts";

const CTX = { telegramOn: true, telegramSetUp: true, repliesOn: 0, canRecord: true };
const here = (v: SpeechView): ProviderView => v.providers.find((p) => p.id === LOCAL_ID)!;
const badges = (v: SpeechView) => Object.fromEntries(abilitiesOf(v, undefined, CTX).map((a) => [a.id, a.badge?.text]));

describe("the state of this computer's files in words", () => {
  test("each state has one sentence with its sizes", () => {
    expect(filesLine(ready(LISTEN_BYTES), "listen")).toBe("Ready · 34 MB");
    expect(filesLine(fetching(12_900_000, LISTEN_BYTES), "listen")).toBe("Getting its files · 12 of 34 MB");
    expect(filesLine(fetching(0, LISTEN_BYTES), "listen")).toBe("Getting its files · starting");
    expect(filesLine(missing(LISTEN_BYTES), "listen")).toBe("Not here yet · 34 MB. It comes by itself the first time you speak.");
    expect(filesLine(failed(LISTEN_BYTES), "listen")).toBe(NO_SPACE);
  });
  test("the tab says the state that matters most, never ready while a set is not", () => {
    const words = (l: Parameters<typeof hereView>[0], s: Parameters<typeof hereView>[1]) => tabWords(here(hereView(l, s)), 0, false).text;
    expect(words(ready(LISTEN_BYTES), ready(SPEAK_BYTES))).toBe("Ready");
    expect(words(ready(LISTEN_BYTES), fetching(60_000_000, SPEAK_BYTES))).toBe("60 of 156 MB");
    expect(words(ready(LISTEN_BYTES), missing(SPEAK_BYTES))).toBe("Comes by itself");
    expect(words(failed(LISTEN_BYTES), missing(SPEAK_BYTES))).toBe("Not here yet");
  });
});

describe("the status line and what voice can do", () => {
  test("no keys, both sets ready: this computer does it all and nothing is asked for", () => {
    const v = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES));
    expect(heroLine(v)).toEqual({ state: "ready", text: "Voice is ready. You can talk and your managers can talk back, all on this computer.", tone: "success" });
    expect(heroFix(v)).toBeNull();
    expect(keyFixes(v)).toBeNull();
    expect(badges(v)).toMatchObject({ mic: "Ready · this computer", conversation: "Ready · this computer", telegram: "Ready · this computer" });
  });
  test("nothing fetched: they come by themselves, no step is asked for", () => {
    const v = hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES));
    expect(heroLine(v)).toMatchObject({ state: "coming", text: "This computer's files come by themselves the first time you use it (190 MB)." });
    expect(heroFix(v)).toBeNull();
    expect(badges(v)).toMatchObject({ mic: "Comes by itself", conversation: "Comes by itself", replies: "Comes by itself" });
  });
  test("one set still coming: what works meanwhile, and how far the other is", () => {
    const v = hereView(ready(LISTEN_BYTES), fetching(60_000_000, SPEAK_BYTES));
    expect(heroLine(v)).toMatchObject({ state: "coming", text: "You can talk to your managers. They talk back once this computer has its files: 60 of 156 MB." });
    expect(badges(v)).toMatchObject({ mic: "Ready · this computer", conversation: "Getting ready · 60 of 156 MB" });
    expect(heroLine(hereView(fetching(12_000_000, LISTEN_BYTES), fetching(0, SPEAK_BYTES))).text).toBe("Voice starts by itself once this computer has its files: 12 of 190 MB.");
  });
  test("the sentence counts every set still to get, also where the Mac's own voice speaks meanwhile", () => {
    const mac = (v: SpeechView): SpeechView => ({ ...v, builtInVoice: { only: false, lacks: null } });
    expect(heroLine(mac(hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toContain("(190 MB)");
    expect(heroLine(mac(hereView(ready(LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toContain("(156 MB)");
    expect(heroLine(mac(hereView(fetching(12_000_000, LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toContain("12 of 190 MB");
  });
  const macVoice = (v: SpeechView): SpeechView => ({ ...v, builtInVoice: { only: false, lacks: null } });
  test.each([["missing", missing(LISTEN_BYTES), missing(SPEAK_BYTES)], ["fetching", fetching(12_000_000, LISTEN_BYTES), fetching(100_000_000, SPEAK_BYTES)]] as const)(
    "only the Mac's voice speaks while both sets are %s: the lead says so", (_state, listen, speak) => {
      expect(heroLine(macVoice(hereView(listen, speak))).text).toStartWith("Your managers can already talk, with this Mac's voice for now. ");
    });
  test("another ready service speaks meanwhile: the plain lead", () => {
    const v = patched("openrouter", { can: ["speak"], listen: null, keySaved: true, status: "ready" }, macVoice(hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES))));
    expect(heroLine(v).text).toStartWith("Your managers can talk to you. ");
  });
  test("speaking files here: the plain lead", () => {
    expect(heroLine(macVoice(hereView(missing(LISTEN_BYTES), ready(SPEAK_BYTES)))).text).toStartWith("Your managers can talk to you. ");
  });
  test("no Mac voice and no service: nobody is said to talk", () => {
    const text = heroLine(hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES))).text;
    expect(text).not.toContain("Mac");
    expect(text).not.toContain("Your managers can");
  });
  test("listening files failed while only the Mac's voice speaks", () => {
    expect(heroLine(macVoice(hereView(failed(LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toBe(`Your managers can talk with this Mac's voice for now, but you can't talk to them yet. ${NO_SPACE}`);
  });
  test("a service that works meanwhile is said to work, also on a Mac's own voice", () => {
    const v = hereView(fetching(12_000_000, LISTEN_BYTES), ready(SPEAK_BYTES), VIEW);
    expect(heroLine(v)).toMatchObject({ state: "coming", text: "Voice works. This computer is getting its own files: 12 of 34 MB." });
    expect(badges(v).mic).toBe("Ready");
  });
  test("files that could not come: the reason, and a way to this computer's panel", () => {
    const v = hereView(failed(LISTEN_BYTES), missing(SPEAK_BYTES));
    expect(heroLine(v)).toEqual({ state: "failed", text: `Voice doesn't work yet. ${NO_SPACE}`, tone: "warning" });
    expect(heroFix(v)).toEqual({ label: "See this computer", spot: "speech-local" });
  });
  test("a language it can't hear: it says which ones it hears and offers a key there", () => {
    const v = deafView();
    expect(heroLine(v).text).toBe("Your managers can talk to you. This computer hears Indonesian, Malay, English, Spanish, Italian and Portuguese. For your language, add an OpenAI or OpenRouter key.");
    expect(heroFix(v)?.spot).toBe(LISTEN_KEY_SPOT);
    expect(keyFixes(v)?.fixes).toHaveLength(1);
    expect(badges(v).mic).not.toContain("Ready");
  });
});

describe("which tab opens, and what Undo goes back to", () => {
  test("this computer first, unless a key was refused or an address is bad", () => {
    const v = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES), VIEW);
    expect(firstTab(v)).toBe("local");
    expect(firstTab(patched("openai", { status: "refused" }, v))).toBe("openai");
    expect(firstTab(VIEW)).toBe("openrouter"); // where it can't run
  });
  test("the first choices and the live writer are kept as they were", () => {
    const v = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES), VIEW, "openrouter");
    const config = (live: unknown, on: boolean) => ({ settings: [{ key: "speech.live", value: live }, { key: "speech.livePreview", value: on }] }) as unknown as ConfigView;
    expect(beforeHere(here(v), v, config("browser", true))).toEqual({ primary: { listen: "openrouter", speak: "openrouter" }, live: "browser" });
    expect(beforeHere(here(v), v, config("openai", false))).toEqual({ primary: { listen: "openrouter", speak: "openrouter" } }); // live words are off: not touched
    expect(beforeHere(here(v), v, config("local", true))).not.toHaveProperty("live");
  });
});

describe("watchFiles", () => {
  const coming = hereView(fetching(1_000_000, LISTEN_BYTES), ready(SPEAK_BYTES));
  const more = hereView(fetching(20_000_000, LISTEN_BYTES), ready(SPEAK_BYTES));
  const done = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES));
  /** Runs a watch until it ends; `shown` is every view the page got. */
  const run = (answers: SpeechView[], over: Partial<FilesWatch> = {}) => new Promise<SpeechView[]>((resolve) => {
    const shown: SpeechView[] = [];
    let now = coming;
    watchFiles({ current: () => now, read: async () => answers.shift()!, hidden: () => false, show: (v) => { now = v; shown.push(v); }, end: () => resolve(shown), every: 1, ...over });
  });

  test("reads on until nothing is on its way, then ends", async () => {
    expect(await run([more, done])).toEqual([more, done]);
    expect(filesComing(coming)).toBe(true);
    expect(filesComing(done)).toBe(false);
    expect(filesComing(VIEW)).toBe(false);
  });
  test("asks nothing while the tab is hidden, and goes on when it is back", async () => {
    let asks = 0;
    let looks = 0;
    await run([], { hidden: () => ++looks <= 3, read: async () => { asks++; return done; } });
    expect([looks, asks]).toEqual([4, 1]);
  });
  test("an answer from before a press on the page is dropped", async () => {
    let now = coming;
    const shown: SpeechView[] = [];
    let reads = 0;
    await new Promise<void>((resolve) => {
      watchFiles({ current: () => now, hidden: () => false, every: 1, end: resolve, show: (v) => { now = v; shown.push(v); },
        read: async () => { if (++reads === 1) { now = more; return coming; } return done; } });
    });
    expect(shown).toEqual([done]);
  });
  test("a failed read is said in the log and tried again; stop ends it", async () => {
    let reads = 0;
    expect(await run([], { read: async () => { if (++reads === 1) throw new Error("gone for a moment"); return done; } })).toEqual([done]);
    let asked = 0;
    const stop = watchFiles({ current: () => coming, read: async () => { asked++; return more; }, hidden: () => false, show: () => {}, end: () => {}, every: 1 });
    stop();
    await Bun.sleep(10);
    expect(asked).toBe(0);
  });
});

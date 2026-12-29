import { describe, expect, test } from "bun:test";
import type { SpeechView } from "../src/web/lib/speech.client.ts";
import { cantOf, cantRun, filesComing, filesLine, watchFiles, type FilesWatch } from "../src/web/lib/speech.here.ts";
import { abilitiesOf, heroLine } from "../src/web/lib/voice.abilities.ts";
import { CANT_VIEW, deafView, failed, fetching, hereView, LISTEN_BYTES, missing, NO_SPACE, ready, READY_VIEW, SPEAK_BYTES } from "./fixtures/speech/here.fixture.ts";

const CTX = { telegramOn: true, telegramSetUp: true, repliesOn: 0, canRecord: true };
const badges = (v: SpeechView) => Object.fromEntries(abilitiesOf(v, undefined, CTX).map((a) => [a.id, a.badge?.text]));
const mac = (v: SpeechView): SpeechView => ({ ...v, builtInVoice: { only: false, lacks: null } });

test("each state of the files has one sentence with its sizes", () => {
  expect(filesLine(ready(LISTEN_BYTES), "listen")).toBe("Ready · 34 MB");
  expect(filesLine(fetching(12_900_000, LISTEN_BYTES), "listen")).toBe("Getting its files · 12 of 34 MB");
  expect(filesLine(fetching(0, LISTEN_BYTES), "listen")).toBe("Getting its files · starting");
  expect(filesLine(missing(LISTEN_BYTES), "listen")).toBe("Not here yet · 34 MB. It comes by itself the first time you speak.");
  expect(filesLine(failed(LISTEN_BYTES), "listen")).toBe(NO_SPACE);
});

test("what an older host doesn't say counts as able", () => {
  const { cant: _c, ...old } = READY_VIEW;
  expect([cantOf(old as SpeechView, "listen"), cantRun(old as SpeechView), cantRun(CANT_VIEW), cantRun(deafView())]).toEqual([null, false, true, false]);
});

describe("the status line and what voice can do", () => {
  test("both sets here: this computer does it all", () => {
    expect(heroLine(READY_VIEW)).toEqual({ state: "ready", text: "Voice is ready. You can talk and your managers can talk back, all on this computer.", tone: "success" });
    expect(badges(READY_VIEW)).toMatchObject({ mic: "Ready", conversation: "Ready", telegram: "Ready" });
  });
  test("nothing fetched: they come by themselves; nobody is said to talk", () => {
    const v = hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES));
    expect(heroLine(v)).toMatchObject({ state: "coming", text: "This computer's files come by themselves the first time you use it (190 MB)." });
    expect(badges(v)).toMatchObject({ mic: "Comes by itself", conversation: "Comes by itself", replies: "Comes by itself" });
  });
  test("one set still coming: what works meanwhile, and how far the other is", () => {
    const v = hereView(ready(LISTEN_BYTES), fetching(60_000_000, SPEAK_BYTES));
    expect(heroLine(v)).toMatchObject({ state: "coming", text: "You can talk to your managers. They talk back once this computer has its files: 60 of 156 MB." });
    expect(badges(v)).toMatchObject({ mic: "Ready", conversation: "Getting ready · 60 of 156 MB" });
    expect(heroLine(hereView(fetching(12_000_000, LISTEN_BYTES), fetching(0, SPEAK_BYTES))).text).toBe("Voice starts by itself once this computer has its files: 12 of 190 MB.");
  });
  test("the sentence counts every set still to get, also where the Mac's own voice speaks meanwhile", () => {
    expect(heroLine(mac(hereView(missing(LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toContain("(190 MB)");
    expect(heroLine(mac(hereView(ready(LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toContain("(156 MB)");
    expect(heroLine(mac(hereView(fetching(12_000_000, LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toContain("12 of 190 MB");
  });
  test.each([["missing", missing(LISTEN_BYTES), missing(SPEAK_BYTES)], ["fetching", fetching(12_000_000, LISTEN_BYTES), fetching(100_000_000, SPEAK_BYTES)]] as const)(
    "only the Mac's voice speaks while both sets are %s: the lead says so", (_state, listen, speak) => {
      expect(heroLine(mac(hereView(listen, speak))).text).toStartWith("Your managers can already talk, with this Mac's voice for now. ");
    });
  test("speaking files here: the plain lead", () => {
    expect(heroLine(mac(hereView(missing(LISTEN_BYTES), ready(SPEAK_BYTES)))).text).toStartWith("Your managers can talk to you. ");
  });
  test("files that could not come: the reason, said quietly", () => {
    expect(heroLine(hereView(failed(LISTEN_BYTES), missing(SPEAK_BYTES)))).toEqual({ state: "failed", text: `Voice doesn't work yet. ${NO_SPACE}`, tone: "info" });
    expect(heroLine(mac(hereView(failed(LISTEN_BYTES), missing(SPEAK_BYTES)))).text).toBe(`Your managers can talk with this Mac's voice for now, but you can't talk to them yet. ${NO_SPACE}`);
  });
  test("a language it can't hear is named, with the ones it hears; unknown language: no name", () => {
    expect(heroLine(deafView(), "French").text).toBe("Your managers can talk to you. This computer can't hear French yet. It hears Indonesian, Malay, English, Spanish, Italian and Portuguese.");
    expect(heroLine(deafView())).toMatchObject({ state: "language", tone: "info", text: expect.not.stringContaining("null") });
    expect(badges(deafView())).toMatchObject({ mic: "Not in your language yet", conversation: "Not in your language yet", telegram: "Not in your language yet" });
  });
  test("nothing runs here: one sentence", () => {
    expect(heroLine(CANT_VIEW)).toEqual({ state: "machine", tone: "info", text: "Voice can't run on this computer. It needs 64-bit macOS, Windows, or Linux with glibc. Text works as always." });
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
    expect(filesComing(CANT_VIEW)).toBe(false);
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

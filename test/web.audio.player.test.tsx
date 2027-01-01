import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { AudioPlayer, saveName } from "../src/web/components/audio.player.tsx";
import { ProofCard } from "../src/web/components/proof.card.tsx";
import { AUDIO_PREFS_KEY, resetAudioPrefs, setAudioPrefs } from "../src/web/lib/audio.prefs.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { Proof, ProofTrack } from "../src/proofs/proofs.types.ts";
import { allIn, fakeMediaPage, named, propsOf, settle, type FakePage } from "./media.fake.helpers.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const at = new Date(2026, 11, 20, 11, 22).getTime();
const wave = "kt".repeat(24);
const TRACKS: ProofTrack[] = [{ file: "/1.m4a", at, title: "Calm", ms: 10_000, wave }, { file: "/2.m4a", at, title: "Warm" }, { file: "/3.m4a", at, ms: 30_000 }];
const proof = (tracks?: ProofTrack[]): Proof => ({ cmProof: 1, task: 2, kind: "audio", caption: "Three voices", after: { file: "/1.m4a", at }, tracks });

let page: FakePage;
let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
let kept = new Map<string, string>();
let blocked = false;
const { warn } = console;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(window.location, { hostname: "localhost" });
  const ask = <T,>(fn: () => T): T => { if (blocked) throw new Error("blocked"); return fn(); };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => ask(() => kept.get(k) ?? null), setItem: (k: string, v: string) => ask(() => { kept.set(k, v); }) } });
});
afterAll(async () => {
  await Bun.sleep(20);
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
  restore();
});
beforeEach(() => {
  console.warn = () => {};
  kept = new Map();
  blocked = false;
  resetAudioPrefs();
  page = fakeMediaPage();
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => { flushSync(() => root.unmount()); await settle(); page.restore(); resetAudioPrefs(); setCurrentLang("en"); console.warn = warn; });

const draw = (tracks?: ProofTrack[]) => flushSync(() => root.render(<ProofCard proof={proof(tracks)} />));
const tap = async (label: string) => { flushSync(() => press(box, label)); await settle(); };
const el = () => page.made[0]!;
const rows = () => allIn(box, "LI").map((li) => li.textContent);
const current = () => allIn(box, "LI").findIndex((li) => li.childNodes[0]!.getAttribute!("aria-current") === "true");
const position = () => named(box, "Position");
const key = async (k: string, target: object) => {
  let stopped = false;
  flushSync(() => propsOf(allIn(box, "DIV").find((d) => d.getAttribute!("role") === "group")).onKeyDown({ key: k, target, preventDefault: () => { stopped = true; } }));
  await settle();
  return stopped;
};
const DIV = { tagName: "DIV", dataset: {} };

test("the card says Audio and the time, shows each track, and asks for nothing before play", async () => {
  draw(TRACKS);
  await settle();
  expect([page.links, page.asked]).toEqual([[], []]);
  expect(allIn(box, "SPAN").some((s) => s.textContent === "Audio")).toBe(true);
  expect(allIn(box, "TIME")).toHaveLength(1);
  expect(rows()).toEqual(["Calm0:10", "2Warm", "3Audio 30:30"]);
  expect(named(box, "Play Calm, 0:10").getAttribute!("aria-current")).toBe("true");
  expect(position().getAttribute!("aria-valuetext")).toBe("0:00 of 0:10");
});

test("a card without its tracks plays its one file, untitled", async () => {
  draw(undefined);
  expect(rows()).toEqual([]);
  await tap("Play");
  expect(page.links).toEqual(["/1.m4a"]);
});

test("the wave is 48 bars from low to high, its played part in the accent colour; without one a plain bar of the same height", async () => {
  draw(TRACKS);
  const bars = () => allIn(box, "SPAN").filter((s) => (s.getAttribute!("class") ?? "").includes("min-w-0 flex-1 rounded-full"));
  expect(bars()).toHaveLength(48);
  expect(bars().slice(0, 2).map((b) => (b as unknown as { style: { height: string } }).style.height)).toEqual(["10%", "100%"]);
  flushSync(() => propsOf(position()).onChange({ target: { value: "5" } }));
  expect(bars().filter((b) => b.getAttribute!("class")!.includes("bg-primary"))).toHaveLength(24);
  const height = () => position().getAttribute!("class");
  const before = height();
  await tap("Play Warm");
  expect(bars()).toHaveLength(0);
  expect(height()).toBe(before);
});

test("a place chosen before play is where it starts, and its time is read out", async () => {
  draw(TRACKS);
  flushSync(() => propsOf(position()).onChange({ target: { value: "4" } }));
  expect(position().getAttribute!("aria-valuetext")).toBe("0:04 of 0:10");
  await tap("Play");
  el().data(10);
  expect(el().currentTime).toBe(4);
});

test("back and forward jump 10 s and stay inside the sound", async () => {
  draw([{ file: "/1.m4a", at, ms: 25_000 }]);
  await tap("Play");
  el().data(25);
  for (const [label, s] of [["Forward 10 seconds", 10], ["Forward 10 seconds", 20], ["Back 10 seconds", 10], ["Back 10 seconds", 0], ["Back 10 seconds", 0]] as const) {
    await tap(label);
    expect(el().currentTime).toBe(s);
  }
});

test("the next track starts by itself, its length shows once known, and after the last it stops", async () => {
  draw(TRACKS);
  await tap("Play");
  el().data(10);
  el().end();
  await settle();
  expect([current(), page.links.at(-1), el().paused]).toEqual([1, "/2.m4a", false]);
  expect(rows()[1]).toBe("Warm");
  el().data(20);
  expect(rows()[1]).toBe("Warm0:20");
  el().end();
  await settle();
  el().data(30);
  el().end();
  await settle();
  expect([current(), page.links.length, el().paused]).toEqual([2, 3, true]);
  expect(rows()[1]).toBe("2Warm0:20");
  named(box, "Play Audio 3, 0:30");
});

test("repeat: all goes from the last to the first, this one plays the same again", async () => {
  draw(TRACKS);
  await tap("Repeat: off");
  await tap("Repeat: this one");
  expect(named(box, "Repeat: all").getAttribute!("aria-pressed")).toBe("true");
  await tap("Play Audio 3, 0:30");
  el().data(30);
  el().end();
  await settle();
  expect([current(), el().paused]).toEqual([0, false]);
  await tap("Repeat: all");
  await tap("Repeat: off");
  el().data(10);
  const links = page.links.length;
  el().end();
  await settle();
  expect([current(), el().paused, el().currentTime, page.links.length]).toEqual([0, false, 0, links]);
});

test("a single sound offers no Repeat: all", async () => {
  draw([TRACKS[0]!]);
  await tap("Repeat: off");
  await tap("Repeat: this one");
  named(box, "Repeat: off");
  expect(box.textContent).toContain("Calm");
});

test("a click plays another track from its start; on the current one it pauses and goes on", async () => {
  draw(TRACKS);
  await tap("Play Audio 3, 0:30");
  el().data(30);
  el().tick(7);
  await tap("Pause Audio 3, 0:30");
  expect([el().paused, el().hasAttribute("src")]).toEqual([true, true]);
  await tap("Play Audio 3, 0:30");
  expect([el().paused, el().currentTime]).toEqual([false, 7]);
  await tap("Play Calm, 0:10");
  el().data(10);
  expect([current(), el().currentTime]).toEqual([0, 0]);
});

test("speed, volume and mute hold for the next track and after a reload", async () => {
  draw(TRACKS);
  await tap("Play");
  flushSync(() => propsOf(named(box, "Speed")).onChange({ target: { value: "1.5" } }));
  flushSync(() => propsOf(named(box, "Volume")).onChange({ target: { value: "40" } }));
  await settle();
  expect([el().playbackRate, el().preservesPitch, el().volume]).toEqual([1.5, true, 0.4]);
  await tap("Mute");
  expect(el().muted).toBe(true);
  await tap("Play Warm");
  expect(el().playbackRate).toBe(1.5);
  expect(JSON.parse(kept.get(AUDIO_PREFS_KEY)!)).toEqual({ speed: 1.5, volume: 0.4, muted: true });
  flushSync(() => root.render(<></>));
  resetAudioPrefs();
  draw(TRACKS);
  await settle();
  const again = page.made.at(-1)!;
  expect([again.playbackRate, again.volume, again.muted]).toEqual([1.5, 0.4, true]);
  await tap("Unmute");
  expect([again.volume, again.muted]).toEqual([0.4, false]);
});

test("without storage, or with a broken value in it, the choices still work", async () => {
  kept.set(AUDIO_PREFS_KEY, '{"speed":9,"volume":"loud","muted":1}');
  draw(TRACKS);
  await settle();
  expect([el().playbackRate, el().volume, el().muted]).toEqual([1, 1, false]);
  blocked = true;
  resetAudioPrefs();
  flushSync(() => setAudioPrefs({ speed: 2 }));
  await settle();
  expect(el().playbackRate).toBe(2);
});

test("Space and the arrows work in the player, not on a control that uses the key itself", async () => {
  draw(TRACKS);
  expect(await key(" ", DIV)).toBe(true);
  expect(el().paused).toBe(false);
  el().data(10);
  await key("ArrowRight", DIV);
  expect(el().currentTime).toBe(5);
  await key("ArrowLeft", { tagName: "INPUT", dataset: {} });
  expect(el().currentTime).toBe(0);
  expect(await key(" ", { tagName: "BUTTON", dataset: {} })).toBe(false);
  expect(await key("ArrowRight", { tagName: "INPUT", dataset: { keys: "own" } })).toBe(false);
  expect(await key("ArrowRight", { tagName: "SELECT", dataset: {} })).toBe(false);
  expect([el().paused, el().currentTime]).toEqual([false, 0]);
});

test("a missing track says so in its row and is passed over; when all are gone one line says it", async () => {
  page.gone = new Set(["/2.m4a"]);
  draw(TRACKS);
  await tap("Play");
  el().data(10);
  el().end();
  await settle();
  expect(rows()[1]).toContain("The sound is no longer on this computer.");
  expect([current(), page.links, el().paused]).toEqual([2, ["/1.m4a", "/2.m4a", "/3.m4a"], false]);
  page.gone = new Set(["/1.m4a", "/3.m4a"]);
  await tap("Play Calm, 0:10");
  expect(page.links.at(-1)).toBe("/1.m4a"); // he chose it, so nothing else starts in its place
  await tap("Play Audio 3, 0:30");
  expect(box.textContent).toContain("The sound is no longer on this computer.Three voices");
  expect(allIn(box, "BUTTON")).toHaveLength(0);
});

test("a server error says it in the player, in his language", async () => {
  setCurrentLang("id");
  page.status = 500;
  draw(TRACKS);
  await tap("Putar");
  expect(box.textContent).toContain("Suaranya belum bisa dimuat.");
  page.status = 200;
  await tap("Coba lagi");
  expect(el().paused).toBe(false);
  expect(box.textContent).not.toContain("belum bisa");
});

test("download saves under a readable name, from a link of its own and without reading the file here", async () => {
  const saved: object[] = [];
  const proto = Object.getPrototypeOf(tinyBox()) as { click?: () => void };
  proto.click = function (this: { href: string; download: string }) { saved.push({ href: this.href, name: this.download }); };
  draw(TRACKS);
  await tap("Download");
  await tap("Play Audio 3, 0:30");
  await tap("Download");
  delete proto.click;
  expect(saved).toEqual([{ href: "/api/files/media/1", name: "Calm.m4a" }, { href: "/api/files/media/3", name: "Three voices 3.m4a" }]);
  expect(page.asked).toEqual([]);
});

test("a file name keeps its words and its real extension, whatever the title holds", () => {
  expect(saveName('a/b: "c"?\n…', "/x/9.M4A")).toBe("a b c ….m4a");
  expect(saveName("...", "/x/9.mp3")).toBe("audio.mp3");
  expect(saveName("W".repeat(200), "/x/9.mp3")).toHaveLength(84);
});

test("every control has a name, and a long title is cut with its full text at hand", () => {
  const long = "W".repeat(40);
  draw([{ ...TRACKS[0]!, title: long }, TRACKS[1]!]);
  for (const name of ["BUTTON", "INPUT", "SELECT"]) for (const c of allIn(box, name)) expect(c.getAttribute!("aria-label")).toBeTruthy();
  expect(allIn(box, "SPAN").find((s) => s.getAttribute!("title") === long)!.getAttribute!("class")).toContain("truncate");
});

test("the card leaves while a sound plays: silent and without a link", async () => {
  flushSync(() => root.render(<AudioPlayer tracks={[{ file: "/1.m4a" }]} name="Sound" saveAs="x" />));
  await tap("Play");
  el().data(10);
  flushSync(() => root.render(<></>));
  expect([el().paused, el().hasAttribute("src")]).toEqual([true, false]);
});

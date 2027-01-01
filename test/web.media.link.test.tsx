import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { AudioPlayer } from "../src/web/components/audio.player.tsx";
import { VideoPlayer } from "../src/web/components/video.player.tsx";
import { allIn, fakeMediaPage, propsOf, settle, SLOW_HERE_MS, type FakePage } from "./media.fake.helpers.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// A video (and sound) plays from a link while it loads; one at a time in the page.

let page: FakePage;
let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
const { warn } = console;

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(window.location, { hostname: "localhost" });
});
afterAll(async () => { await Bun.sleep(20); restore(); });
beforeEach(() => {
  console.warn = () => {};
  page = fakeMediaPage();
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => { flushSync(() => root.unmount()); await settle(); page.restore(); console.warn = warn; });

const Video = ({ file }: { file: string }) => <VideoPlayer file={file} name={file} still={`${file}.webp`} ms={52_000} className="" />;
const draw = (...files: string[]) => flushSync(() => root.render(<>{files.map((f) => <Video key={f} file={f} />)}</>));
const tap = async (label: string) => { flushSync(() => press(box, label)); await settle(); };
const slow = async () => { await Bun.sleep(SLOW_HERE_MS + 20); await settle(); };
const SLOW = "Slow connection, still loading…";

test("nothing is asked before play; the still stays until the player has its link, and no Loading stands in its place", async () => {
  draw("/a.mp4");
  await settle();
  expect(page.links).toEqual([]);
  flushSync(() => press(box, "Play /a.mp4"));
  expect(allIn(box, "IMG")).toHaveLength(1);
  await settle();
  const [el] = page.made;
  expect(page.links).toEqual(["/a.mp4"]);
  expect([el!.getAttribute("src"), el!.getAttribute("poster"), el!.paused]).toEqual(["/api/files/media/1", "/a.mp4.webp", false]);
  expect(propsOf(el).controls).toBe(true);
  expect(allIn(box, "BUTTON")).toHaveLength(0);
  expect(box.textContent).not.toContain("Loading");
});

test("nothing new for a while says so until data comes; Try again gets a new link at the same second", async () => {
  draw("/a.mp4");
  await tap("Play /a.mp4");
  const [el] = page.made;
  await slow();
  expect(box.textContent).toContain(SLOW);
  el!.data(52);
  expect(box.textContent).not.toContain(SLOW);
  el!.tick(20);
  await slow();
  expect(box.textContent).toContain(SLOW);
  await tap("Try again");
  expect(el!.getAttribute("src")).toBe("/api/files/media/2");
  el!.data(52);
  expect([el!.currentTime, el!.paused]).toEqual([20, false]);
  expect(box.textContent).not.toContain(SLOW);
});

test("a paused or finished video is never called slow", async () => {
  draw("/a.mp4");
  await tap("Play /a.mp4");
  page.made[0]!.data(52);
  page.made[0]!.paused = true;
  page.made[0]!.emit("pause");
  await slow();
  expect(box.textContent).not.toContain(SLOW);
});

test("a link that ran out while paused is renewed by itself, on from the same second", async () => {
  draw("/a.mp4");
  await tap("Play /a.mp4");
  const el = page.made[0]!;
  el.data(52);
  el.tick(40);
  el.paused = true;
  el.emit("pause");
  // The browser's own play button, then the next piece is refused.
  el.paused = false;
  el.emit("play");
  el.breaks();
  await settle();
  expect(page.links).toHaveLength(2);
  el.data(52);
  expect([el.currentTime, el.paused, el.getAttribute("src")]).toEqual([40, false, "/api/files/media/2"]);
  // It went on, so a later end of the link is renewed again.
  el.tick(50);
  el.breaks();
  await settle();
  expect(page.links).toHaveLength(3);
});

test("a second error in a row is a failure with Try again, not a loop", async () => {
  draw("/a.mp4");
  await tap("Play /a.mp4");
  page.made[0]!.breaks();
  await settle();
  page.made[0]!.breaks();
  await settle();
  expect(page.links).toHaveLength(2);
  expect(box.textContent).toContain("Could not load the video.");
  await tap("Try again");
  expect(page.links).toHaveLength(3);
  expect(box.textContent).not.toContain("Could not load");
});

test("a server error says it could not load; a missing file says it is gone, with nothing to press", async () => {
  page.status = 500;
  draw("/a.mp4");
  await tap("Play /a.mp4");
  expect(box.textContent).toContain("Could not load the video.");
  page.status = 200;
  page.gone.add("/a.mp4");
  await tap("Try again");
  expect(box.textContent).toBe("The video is no longer on this computer.");
  expect(allIn(box, "BUTTON")).toHaveLength(0);
});

test("one plays at a time: the other stops, gives its link back and goes on from its second", async () => {
  flushSync(() => root.render(<><Video file="/a.mp4" /><AudioPlayer tracks={[{ file: "/b.m4a", ms: 9000 }]} name="Sound" saveAs="b" /></>));
  const [a, b] = page.made;
  await tap("Play /a.mp4");
  a!.data(52);
  a!.tick(12);
  await tap("Play");
  expect([a!.paused, a!.hasAttribute("src"), b!.paused, b!.hasAttribute("src")]).toEqual([true, false, false, true]);
  expect(box.textContent).toContain("0:12 of 0:52");
  await tap("Play /a.mp4");
  a!.data(52);
  expect([a!.currentTime, a!.paused, b!.paused, b!.hasAttribute("src")]).toEqual([12, false, true, false]);
});

test("another player started while the link is still on its way: only the last one sounds", async () => {
  draw("/a.mp4", "/b.mp4");
  flushSync(() => { press(box, "Play /a.mp4"); press(box, "Play /b.mp4"); });
  await settle();
  expect(page.made.map((m) => [m.paused, m.hasAttribute("src")])).toEqual([[true, false], [false, true]]);
});

test("pressed twice before its link came, then another player: the first request is dropped too", async () => {
  draw("/a.mp4", "/b.mp4");
  for (const file of ["/a.mp4", "/a.mp4", "/b.mp4"]) flushSync(() => press(box, `Play ${file}`));
  await settle();
  expect(page.made.map((m) => [m.paused, m.hasAttribute("src")])).toEqual([[true, false], [false, true]]);
});

test("a play the browser refuses stays ready without an error, and the next press plays", async () => {
  page.refuse = true;
  flushSync(() => root.render(<AudioPlayer tracks={[{ file: "/b.m4a", ms: 9000 }]} name="Sound" saveAs="b" />));
  await tap("Play");
  await slow();
  expect(page.made[0]!.paused).toBe(true);
  for (const word of [SLOW, "Could not load", "Try again"]) expect(box.textContent).not.toContain(word);
  await tap("Play"); // still called Play, so it is shown as paused
  expect([page.made[0]!.paused, page.links.length]).toEqual([false, 1]);
});

test("the card leaves while it plays: silent, without a link; a link that comes later is not taken", async () => {
  draw("/a.mp4");
  await tap("Play /a.mp4");
  const a = page.made[0]!;
  a.data(52);
  flushSync(() => root.render(<Video key="b" file="/b.mp4" />));
  expect([a.paused, a.hasAttribute("src")]).toEqual([true, false]);
  flushSync(() => press(box, "Play /b.mp4"));
  flushSync(() => root.render(<></>));
  await settle();
  expect([page.made[1]!.paused, page.made[1]!.hasAttribute("src")]).toEqual([true, false]);
});

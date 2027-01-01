import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { kindOf, warningOf } from "../src/web/lib/rec.hosted.ts";
import { RecordingPillView, type PillProps } from "../src/web/components/recording.pill.tsx";
import { StopButton } from "../src/web/components/recording.start.tsx";
import { RecorderBigView } from "../src/web/components/recording.wave.tsx";
import { atOf, clampAt, covers, defaultAt, EDGE_PX, fractionOf, placeFor, readKeep, readPlace, stepFree, writePlace, type Keep } from "../src/web/lib/rec.place.ts";
import { createHistory, KEPT, levelOf, QUIET_MS, quietAfter, TICK_MS } from "../src/web/lib/rec.wave.ts";
import { createStage } from "../src/web/lib/rec.stage.ts";
import { REC_SAY } from "../src/web/lib/rec.recorder.ts";

const noop = () => undefined;
const html = renderToStaticMarkup;
const text = (el: Parameters<typeof html>[0]) => html(el).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'");

const PILL = { w: 300, h: 36 };
const box = (x: number, y: number, w: number, h: number, fixed = true): Keep => ({ x, y, w, h, fixed });
/** The Workspace at 1440 px: chats button and title left, icons right, the chat box and the robot at the bottom. */
const workspace = (vw: number, titleEnd: number, iconsFrom: number): Keep[] => [box(330, 8, titleEnd - 330, 32), box(iconsFrom, 6, vw - iconsFrom, 36), box(360, 700, vw - 600, 150), box(vw - 110, 640, 84, 84)];

describe("where the recorder stands", () => {
  test.each([[1440, 551, 975], [1440, 700, 1100], [1000, 460, 800]])("at %p px: in the free middle of the top bar, over no button", (vw, titleEnd, iconsFrom) => {
    const keep = workspace(vw, titleEnd, iconsFrom);
    const win = { w: vw, h: 900 };
    const at = placeFor(defaultAt(PILL, win), PILL, win, keep);
    expect(keep.some((k) => covers(at, PILL, k))).toBe(false);
    expect(at.y).toBeLessThan(12);
  });
  test("no room in the top bar: right under it, still over nothing", () => {
    const keep = workspace(1000, 620, 700), win = { w: 1000, h: 800 };
    const at = placeFor(defaultAt(PILL, win), PILL, win, keep);
    expect(keep.some((k) => covers(at, PILL, k))).toBe(false);
    expect(at.y).toBeGreaterThan(40);
    expect(at.y).toBeLessThan(80);
  });
  test("a phone: centred under the top bar, off the buttons of an open sheet", () => {
    const win = { w: 390, h: 844 }, size = { w: 280, h: 48 };
    expect(defaultAt(size, win)).toEqual({ x: 55, y: 56 });
    const sheet = [box(0, 0, 390, 44), box(8, 52, 40, 40), box(340, 52, 40, 40), box(12, 104, 366, 44)];
    const at = placeFor(defaultAt(size, win), size, win, sheet);
    expect(sheet.some((k) => covers(at, size, k))).toBe(false);
  });
  test("a page full of buttons: what scrolls away is covered before what stays", () => {
    const win = { w: 390, h: 400 }, size = { w: 280, h: 48 };
    const keep = [box(0, 0, 390, 200), box(0, 200, 390, 200, false)];
    const at = placeFor(defaultAt(size, win), size, win, keep);
    expect(covers(at, size, keep[0]!)).toBe(false);
  });
  test("the sign of an open microphone in the top bar is kept off as a whole, its words too", () => {
    const g = globalThis as unknown as { document: unknown; innerWidth: number; innerHeight: number }, old = { document: g.document, innerWidth: g.innerWidth, innerHeight: g.innerHeight };
    const at = (x: number, w: number) => ({ getBoundingClientRect: () => ({ left: x, top: 8, width: w, height: 32 }), contains: () => false, closest: () => null });
    const ear = at(740, 304), turnOff = at(976, 68), self = at(455, 515);
    const drawn: [string, object][] = [["[data-wake-pill]", ear], ["button", turnOff]];
    Object.assign(g, { innerWidth: 1440, innerHeight: 813, document: { querySelectorAll: (sel: string) => drawn.flatMap(([is, el]) => (sel.split(", ").includes(is) ? [el] : [])), elementsFromPoint: () => [] } });
    try {
      const keep = readKeep(self as unknown as Element, false, false);
      expect(keep).toEqual([{ x: 740, y: 8, w: 304, h: 32, fixed: true }]);
      expect(covers({ x: 455, y: 8 }, { w: 515, h: 32 }, keep[0]!)).toBe(true);
    } finally { Object.assign(g, old); }
  });
  test("a free place he chose is kept exactly", () => {
    const win = { w: 1440, h: 900 };
    expect(placeFor({ x: 803, y: 411 }, PILL, win, workspace(1440, 551, 975))).toEqual({ x: 803, y: 411 });
  });
});

describe("moving it", () => {
  test("the place is remembered and stays inside a smaller window", () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const win = { w: 1440, h: 900 };
    const corner = { x: win.w - PILL.w - EDGE_PX, y: win.h - PILL.h - EDGE_PX };
    writePlace(fractionOf(corner, PILL, win), s);
    const small = { w: 390, h: 600 };
    expect(atOf(readPlace(s)!, PILL, win)).toEqual(corner);
    expect(atOf(readPlace(s)!, PILL, small)).toEqual({ x: small.w - PILL.w - EDGE_PX, y: small.h - PILL.h - EDGE_PX });
    writePlace(null, s);
    expect(readPlace(s)).toBeNull();
  });
  test("a broken or blocked store is the default place", () => {
    for (const v of ["{", '{"fx":"a"}', '{"fx":4,"fy":0}', "null"]) expect(readPlace({ getItem: () => v })).toBeNull();
    expect(readPlace({ getItem: () => { throw new Error("blocked"); } })).toBeNull();
  });
  test("it can't leave the window, also when the window is smaller than it", () => {
    expect(clampAt({ x: -50, y: 5000 }, PILL, { w: 800, h: 600 })).toEqual({ x: EDGE_PX, y: 600 - 36 - EDGE_PX });
    expect(clampAt({ x: 90, y: 90 }, PILL, { w: 200, h: 20 })).toEqual({ x: EDGE_PX, y: EDGE_PX });
  });
  test("an arrow key passes over a button instead of getting stuck at it", () => {
    const win = { w: 1000, h: 600 }, button = box(400, 100, 40, 40);
    const at = stepFree({ x: 90, y: 100 }, 1, 0, PILL, win, [button]);
    expect(at.x).toBeGreaterThan(440);
    expect(at.y).toBe(100);
    expect(stepFree({ x: 90, y: 300 }, 0, -1, PILL, win, [])).toEqual({ x: 90, y: 284 });
    expect(stepFree({ x: EDGE_PX, y: 300 }, -1, 0, PILL, win, [])).toEqual({ x: EDGE_PX, y: 300 });
  });
});

describe("the wave", () => {
  const tone = (peak: number) => Float32Array.from({ length: 2048 }, (_, i) => peak * Math.sin(i / 7));
  test("silence is 0, louder is higher, and nothing leaves 0 to 1", () => {
    expect(levelOf(new Float32Array(2048))).toBe(0);
    expect(levelOf(tone(0.0005))).toBe(0);
    const [whisper, talk, shout] = [0.02, 0.15, 1].map((p) => levelOf(tone(p)));
    expect(whisper).toBeGreaterThan(0);
    expect(talk).toBeGreaterThan(whisper! + 0.2);
    expect(shout).toBeGreaterThan(talk!);
    expect(shout).toBeLessThanOrEqual(1);
  });
  test("bars show the loudest of their time, newest last, and scroll out after 20 s", () => {
    const h = createHistory();
    h.push(0, 0.2); h.push(TICK_MS, 0.9); h.push(2 * TICK_MS, 0.4);
    expect(h.bars(3, 2, 3 * TICK_MS).map((v) => Math.round(v * 10) / 10)).toEqual([0, 0.9, 0.4]);
    expect(KEPT * TICK_MS).toBe(20_000);
    h.push(TICK_MS * (KEPT + 10), 0);
    expect(Math.max(...h.bars(KEPT / 2, 2, TICK_MS * (KEPT + 10)))).toBe(0);
  });
  test("a frame that came late holds its level; a tab that was hidden leaves a gap", () => {
    const h = createHistory();
    h.push(0, 0.5); h.push(3 * TICK_MS, 0.5);
    expect(Math.min(...h.bars(4, 1, 3 * TICK_MS))).toBe(0.5);
    h.push(100 * TICK_MS, 0.5);
    expect(h.bars(3, 1, 100 * TICK_MS)).toEqual([0, 0, 0.5]);
  });
  test("no sound for some seconds is a warning; any sound, or a tab that slept, takes it back", () => {
    expect(quietAfter(1000, 1000 + QUIET_MS - 1)).toBe(false);
    expect(quietAfter(1000, 1000 + QUIET_MS)).toBe(true);
    expect(warningOf({ problem: null, muted: false, stalled: false }, true)).toBe(REC_SAY.muted);
    expect(warningOf({ problem: REC_SAY.offline, muted: false, stalled: true }, true)).toBe(REC_SAY.stalled);
  });
});

describe("the pill", () => {
  const pill = (p: Partial<PillProps>) => <RecordingPillView kind="mine" phase="recording" ms={724_000} note="note000001" title="Weekly talk" wave={<i>wave</i>} onPause={noop} onResume={noop} onStop={noop} {...p} />;
  test("recording: dot, wave, time, Pause and Stop; wave and time open the note", () => {
    const out = html(pill({}));
    expect(text(pill({}))).toBe("|wave|12:04|Stop|");
    expect(out).toContain('aria-label="Pause"');
    expect(out).toMatch(/<a href="#\/notes\?id=note000001"[^>]*aria-label="Recording 12:04. Open the note: Weekly talk"/);
    expect(out).toContain('data-act="speak"');
    expect(out).toContain("text-tone-danger-fg");
    expect(out).not.toContain("animate-pulse");
    const paused = html(pill({ phase: "paused" }));
    expect(paused).not.toContain("data-act");
    expect(paused).toContain("lucide-pause");
    expect(html(pill({ phase: "stopping" }))).toContain('data-act="save"');
  });
  test("paused, saving, left behind by a reload, and in another place", () => {
    expect(text(pill({ phase: "paused" }))).toBe("|wave|Paused 12:04|Resume|Stop|");
    const saving = text(pill({ phase: "stopping" }));
    expect(saving).toBe("|Saving the recording…|");
    const left = text(pill({ kind: "left" }));
    expect(left).toContain("|12:04|Continue|Finish|");
    expect(left).toContain("Recording stopped when the page closed.");
    const other = text(pill({ kind: "elsewhere" }));
    expect(other).toBe("|12:04 in another tab or device|");
  });
  test("warnings and hints open under it", () => {
    const out = html(pill({ warning: REC_SAY.offline, hint: REC_SAY.slept }));
    expect(out).toContain("Still recording; keep this tab open.");
    expect(out).toContain(REC_SAY.slept);
    expect(out).toMatch(/role="status"[^>]*absolute/);
  });
  test("while the big recorder is on screen it is dot and time", () => {
    expect(text(pill({ compact: true, warning: REC_SAY.offline }))).toBe("|12:04|");
  });
  test("a named handle to move it by keyboard, 44 px targets on a phone", () => {
    const out = html(pill({}));
    expect(out).toContain('aria-label="Move the recorder"');
    expect(out.match(/max-sm:min-h-touch/g)).toHaveLength(4); // move, open, pause, stop
  });
  test("whose recording is it", () => expect(kindOf({ note: "n1", state: "recording" }, { lockHeld: false, mineNote: "n1", seenBefore: false, movedAgoMs: null })).toBe("left"));
});

describe("elsewhere on the page", () => {
  test("the Record button is the Stop button while his recording runs", () => {
    expect(text(<StopButton phase="recording" ms={5000} onStop={noop} />)).toBe("|0:05|Stop|");
    expect(html(<StopButton phase="stopping" ms={5000} onStop={noop} />)).toContain("disabled");
  });
  test("the open note has the big recorder with Pause and Stop", () => {
    const big = (p: "recording" | "paused") => <RecorderBigView phase={p} ms={65_000} warning={null} hint={null} wave={<i>wave</i>} onPause={noop} onResume={noop} onStop={noop} />;
    expect(text(big("recording"))).toBe("|Recording|1:05|wave|Pause|Stop|The text and the summary come after Stop.|");
    expect(text(big("paused"))).toContain("|Paused|1:05|wave|Resume|Stop|");
  });
  test("the pill waits for the dialog to close, then flies from the button once", () => {
    const s = createStage();
    let told = 0;
    s.subscribe(() => told++);
    s.hold({ x: 1, y: 2, w: 3, h: 4 });
    expect(s.held()).toBe(true);
    s.go();
    expect([s.held(), told]).toEqual([false, 2]);
    expect(s.takeFrom()).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(s.takeFrom()).toBeNull();
    s.hold({ x: 1, y: 2, w: 3, h: 4 });
    s.drop(); // it did not start
    expect([s.held(), s.takeFrom()]).toEqual([false, null]);
  });
});

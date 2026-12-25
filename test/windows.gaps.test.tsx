import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { closedWindowLine } from "../src/commands/hook.context.ts";
import { runOp } from "../src/control/control.run.ts";
import { findOp } from "../src/control/ops.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { serveDashboard } from "../src/server/dashboard.serve.ts";
import { createManagersHub, type ManagersHub } from "../src/server/managers.ws.ts";
import { windowsView, type WindowGap } from "../src/server/windows.api.ts";
import { WindowRow } from "../src/web/components/windows.row.tsx";
import { withGaps } from "../src/web/lib/activity.feed.ts";
import { gapsBetween } from "../src/web/lib/windows.rows.ts";
import { RECENT_MS, windowsLine } from "../src/windows/windows.context.ts";
import { closedGaps, emptyState, MIN_GAP_MS, openGaps, PING_MS, windowKind } from "../src/windows/windows.rules.ts";
import { createWindowRecorder, readWindows, windowsPath, writeJson } from "../src/windows/windows.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
afterEach(() => rmSync(dirname(windowsPath()), { recursive: true, force: true }));

const MIN = 60_000;
const T0 = new Date(2026, 11, 24, 2, 0).getTime();
const at = (min: number) => T0 + min * MIN;
const LAPTOP = "Chrome on macOS, over the network";
const SERVER = "Chrome on macOS";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

/** A recorder on a fake clock; `run` sends a frame of each kind and ticks every ping from `a` to `b` (minutes). */
function dashboard() {
  let now = T0;
  const make = () => createWindowRecorder({ now: () => now });
  let rec = make();
  return {
    run(a: number, b: number, ...kinds: string[]) {
      for (now = at(a); now <= at(b); now += PING_MS) {
        for (const k of kinds) rec.heard(k, now === at(a));
        rec.flush();
      }
    },
    restart: () => (rec = make()),
  };
}
const gaps = () => closedGaps(readWindows() ?? emptyState());
const span = (from: number, to: number) => ({ from: at(from), to: at(to) });

describe("the record", () => {
  test("a gap runs from the last frame heard to the next hello", () => {
    const d = dashboard();
    d.run(0, 10, LAPTOP);
    d.run(10.5, 279.5);
    d.run(280, 281, LAPTOP);
    expect(gaps().filter((g) => !g.kind)).toEqual([span(10, 280)]);
    expect(gaps()).toHaveLength(1); // the laptop's own silence is the same stretch
  });

  test("a short blip is dropped", () => {
    const d = dashboard();
    d.run(0, 1, LAPTOP);
    d.run(1 + MIN_GAP_MS / MIN - 0.5, 5, LAPTOP);
    expect(gaps()).toEqual([]);
  });

  test("a second window keeps it connected, and the laptop's silence is kept", () => {
    const d = dashboard();
    d.run(0, 10, LAPTOP, SERVER);
    d.run(10.5, 270, SERVER);
    expect(openGaps(readWindows()!)).toEqual([{ from: at(10), kind: LAPTOP }]);
    d.run(270.5, 279.5); // the dashboard runs on with no window
    d.run(280, 281, LAPTOP, SERVER);
    expect(gaps().filter((g) => !g.kind)).toEqual([span(270, 280)]);
    expect(gaps().filter((g) => g.kind === LAPTOP)).toEqual([{ ...span(10, 280), kind: LAPTOP }]);
  });

  test("a restart in the middle keeps the gap and marks the downtime unknown", () => {
    const d = dashboard();
    d.run(0, 10, LAPTOP);
    d.run(10.5, 30);
    d.restart();
    d.run(90, 120);
    d.run(120.5, 121, LAPTOP);
    expect(gaps().find((g) => !g.kind)).toEqual({ ...span(10, 120.5), unknown: 60 * MIN });
  });

  test("a restart with the window there does not invent a gap", () => {
    const d = dashboard();
    d.run(0, 10, LAPTOP);
    d.restart();
    d.run(600, 601, LAPTOP);
    expect(gaps()).toEqual([]);
  });

  test("headless and scripted browsers are not the owner's window", () => {
    expect(windowKind(UA.replace("Chrome/", "HeadlessChrome/"), "localhost:4317")).toBeNull();
    expect(windowKind("Bun/1.4.5", "localhost:4317")).toBeNull();
    expect(windowKind(null, "localhost:4317")).toBeNull();
  });

  test("a window from elsewhere is over the network; no host name or IP is stored", () => {
    for (const host of ["localhost:4317", "127.0.0.1:4317", "[::1]:4317", null]) expect(windowKind(UA, host)).toBe(SERVER);
    expect(windowKind(UA, "localhost:4317", "Ana's phone")).toBe("Ana's phone");
    expect(windowKind(UA, "box.example.test", "Ana's phone")).toBe("Ana's phone, over the network");
    const hosts = ["office.localhost:4317", "box.example.test", "192.168.1.5:4317", "[fd00::1]:4317"];
    const rec = createWindowRecorder({ now: () => T0 });
    for (const host of hosts) {
      expect(windowKind(UA, host)).toBe(LAPTOP);
      rec.heard(windowKind(UA, host), true);
    }
    const stored = readFileSync(windowsPath(), "utf8");
    for (const part of ["office", "box.example", "192.168", "fd00"]) expect(stored).not.toContain(part);
  });
});

test("the served socket records a window on hello and hears its pongs", async () => {
  let hub!: ManagersHub;
  let now = T0;
  hub = createManagersHub({ readOnly: true, token: null }, 0, { windows: { now: () => now, pingMs: 20 } });
  const server = serveDashboard({
    hostname: "127.0.0.1", port: 0, websocket: hub.websocket, live: {} as never,
    fetch: (req, s) => (s.upgrade(req, { data: { window: windowKind(req.headers.get("user-agent"), "localhost"), hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null } as never }) ? undefined : new Response(null, { status: 400 })),
  });
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/`, { headers: { "user-agent": UA } } as never);
    await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
    ws.send(JSON.stringify({ type: "hello" }));
    await Bun.sleep(30);
    expect(readWindows()?.kinds).toEqual({ [SERVER]: T0 });
    now = T0 + PING_MS; // nothing is sent by the page: only the pong to the hub's ping moves it
    await Bun.sleep(100);
    expect(readWindows()?.kinds).toEqual({ [SERVER]: T0 + PING_MS });
    ws.close();
  } finally {
    hub.stop();
    server.stop(true);
  }
});

const gapState = (gap: { from: number; to: number; kind?: string }) => writeJson(windowsPath(), { ...emptyState(), alive: gap.to, heard: gap.to, gaps: [gap] });

test("windows.list gives the gaps since a date", async () => {
  gapState(span(10, 280));
  const db = openDb();
  try {
    const run = (since: string) => runOp(findOp("windows.list")!, { since }, { db, caller: { by: "test" } as never });
    expect((await run("2026-12-01")).result).toEqual({ gaps: [{ from: new Date(at(10)).toISOString(), to: new Date(at(280)).toISOString(), minutes: 270 }], open: [] });
    expect((await run("2027-12-01")).result).toEqual({ gaps: [], open: [] });
    await expect(run("soon")).rejects.toThrow("invalid --since");
  } finally {
    db.close();
  }
  expect(windowsView().gaps).toHaveLength(1);
});

describe("the row", () => {
  const gap: WindowGap = { from: new Date(at(10)).toISOString(), to: new Date(at(280)).toISOString(), minutes: 270 };
  const html = (g: WindowGap) => renderToStaticMarkup(<ul><WindowRow gap={g} /></ul>);
  afterEach(() => setCurrentLang("en"));

  test("in English and Indonesian", () => {
    expect(html(gap)).toContain("No dashboard window was connected, 02:10-06:40 (4 h 30 min). The app on this computer kept running; voice, video and recording in a browser cannot run meanwhile.");
    expect(html({ ...gap, unknownMinutes: 10 })).toContain("(4 h 30 min). The app itself was not running for 10 min of that");
    expect(html({ ...gap, unknownMinutes: 10 })).not.toContain("kept running");
    setCurrentLang("id");
    expect(html(gap)).toContain("Tidak ada jendela dashboard yang terhubung, 02.10–06.40 (4 jam 30 menit). Aplikasi di komputer ini tetap berjalan; suara, video, dan rekaman di browser tidak bisa jalan selama itu.");
    expect(html({ ...gap, unknownMinutes: 10 })).toContain("tidak berjalan selama 10 menit");
    expect(html({ ...gap, unknownMinutes: 10 })).not.toContain("tetap berjalan");
  });

  test("neither list shows one window kind's silence", () => {
    const kind = { ...gap, kind: LAPTOP };
    expect(withGaps([], [kind, gap], true).map((i) => i.key)).toEqual([`g:${gap.from}`]);
    expect(gapsBetween([kind, gap], -Infinity, Infinity)).toEqual([gap]);
  });

  test("sits among the notices without pulling in older pages", () => {
    const notice = { key: "n:1", at: new Date(at(300)).toISOString(), source: "notices" as const, group: {} as never };
    expect(withGaps([notice], [gap], false)).toHaveLength(1);
    expect(withGaps([notice], [gap], true)).toHaveLength(2);
    expect(gapsBetween([gap], at(100), at(300))).toEqual([gap]);
    expect(gapsBetween([gap], at(281), Infinity)).toEqual([]);
  });
});

describe("the manager's line", () => {
  const NOW = at(300);
  const owner = { session_id: "s1", prompt: "why was the voice silent?" };

  test("absent without a gap", () => {
    expect(windowsLine("s1", { open: true, now: NOW })).toBe("");
    writeJson(windowsPath(), { ...emptyState(), alive: NOW, heard: NOW });
    expect(closedWindowLine(owner, {}, NOW)).toBe("");
  });

  test("once per gap per session, on the owner's own message", () => {
    gapState(span(10, 280));
    expect(closedWindowLine({ ...owner, prompt: "<task-notification>done</task-notification>" }, {}, NOW)).toBe("");
    expect(closedWindowLine(owner, {}, NOW)).toBe("No dashboard window was connected 02:10-06:40 (this computer's time): check this before calling silence, a cut recording or a slow page a fault.");
    expect(closedWindowLine(owner, {}, NOW)).toBe("");
    expect(windowsLine("s2", { now: NOW })).toContain("02:10-06:40");
    expect(windowsLine("s3", { now: at(280) + RECENT_MS + MIN })).toBe("");
  });

  test("a session start also tells of a window still away", () => {
    writeJson(windowsPath(), { ...emptyState(), alive: NOW, heard: NOW, kinds: { [LAPTOP]: at(10), [SERVER]: NOW } });
    expect(windowsLine("s1", { now: NOW })).toBe("");
    expect(windowsLine("s1", { open: true, now: NOW })).toStartWith(`No window of ${LAPTOP} was connected since 02:10`);
  });

  test("one kind's gap counts from 30 min to 12 h, after the gaps of all windows", () => {
    const kind = (from: number, to: number) => ({ ...span(from, to), kind: LAPTOP });
    writeJson(windowsPath(), { ...emptyState(), alive: at(900), heard: at(900), gaps: [kind(400, 429), kind(100, 821), kind(200, 230), span(190, 200)] });
    const line = windowsLine("s1", { now: at(900) });
    expect(line).toStartWith(`No dashboard window was connected 05:10-05:20; no window of ${LAPTOP} was connected 05:20-05:50 (`);
    expect(line.match(/connected/g)).toHaveLength(2);
  });
});

// A dropped connection: reads wait for the line instead of failing, and one calm sign says so (docs/plans/calm-connection-t2047.md A, B).
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import { StatusChips } from "../src/web/components/shell.status.tsx";
import { SystemDetails } from "../src/web/components/shell.system.details.tsx";
import { SystemCard } from "../src/web/components/shell.system.tsx";
import { Topbar } from "../src/web/components/shell.topbar.tsx";
import { createLine, holdingFetch, line, MAX_TRIES, PROBE_LIMIT_MS, PROBE_PATH, SIGN_AFTER_MS, useLasting } from "../src/web/lib/line.ts";
import { createQueue, MAX_LOW_READS, MAX_READS } from "../src/web/lib/net.queue.ts";
import { awayStatus, syncState } from "../src/web/lib/system.status.ts";
import { closeManagersSocket, getInbox } from "../src/web/lib/use.managers.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

/** Lets promises and body streams settle; the waits under test run on the fake clock. */
const settle = async () => { for (let i = 0; i < 4; i++) await Bun.sleep(0); };
const JSON_TYPE = { "content-type": "application/json" };
const cut = (headers: Record<string, string>) =>
  new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"a":')); }, pull: (c) => c.error(new TypeError("network error")) }), { headers });

/** A fake clock, a server that can be down or frozen, and the chain main.tsx builds: holdingFetch over the queue. */
function setup() {
  let now = 1_000;
  let ids = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const server = { state: "up" as "up" | "down" | "frozen", answer: (_url: string): Response | Promise<Response> => Response.json({ ok: true }) };
  const asked: string[] = [];
  const probes = { sent: 0, open: 0, most: 0 };
  const reads = { open: 0, most: 0 };
  const probe = (_input: unknown, init?: RequestInit): Promise<Response> => {
    probes.sent++;
    probes.most = Math.max(probes.most, ++probes.open);
    const out = server.state === "frozen" ? new Promise<Response>((_, no) => init!.signal!.addEventListener("abort", () => no(init!.signal!.reason)))
      : server.state === "down" ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(new Response("no", { status: 403 }));
    return out.finally(() => { probes.open--; });
  };
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push(url);
    reads.most = Math.max(reads.most, ++reads.open);
    try {
      init?.signal?.throwIfAborted();
      await Bun.sleep(0);
      if (server.state !== "up") throw new TypeError("Failed to fetch");
      return await server.answer(url);
    } finally {
      reads.open--;
    }
  };
  let returned = () => {};
  const lost = createLine({
    send: probe, now: () => now,
    timers: { set: (fn, ms) => { timers.set(++ids, { at: now + ms, fn }); return ids; }, clear: (h) => void timers.delete(h as number) },
    onReturn: (fn) => { returned = fn; return () => { returned = () => {}; }; },
  });
  const signs: boolean[] = [];
  lost.on(() => signs.push(lost.view().lost));
  /** Runs the clock `ms` on, each timer at its time. */
  const pass = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await settle();
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = Math.max(now, next[1].at);
      next[1].fn();
    }
    now = end;
    await settle();
  };
  const get = holdingFetch(createQueue(send, { max: MAX_READS, maxLow: MAX_LOW_READS }), lost);
  return { get, server, asked, probes, reads, line: lost, signs, timers, pass, comeBack: () => returned() };
}

describe("reads over a lost line", () => {
  test("13 reads wait out 5 s and are all answered within 3 s of the return, a queue's worth at once", async () => {
    const t = setup();
    t.server.state = "down";
    const failed: unknown[] = [];
    let done = 0;
    for (let i = 0; i < 13; i++) t.get(`/api/r${i}`).then(async (r) => { expect(await r.json()).toEqual({ ok: true }); done++; }, (e) => failed.push(e));
    await t.pass(5_000);
    expect([done, failed.length]).toEqual([0, 0]);
    expect(t.asked).toHaveLength(13); // not asked again while the line is lost, and none keeps the others from their turn
    t.server.state = "up";
    t.reads.most = 0;
    await t.pass(3_000);
    expect([done, failed.length]).toEqual([13, 0]);
    expect(t.reads.most).toBe(MAX_READS);
    expect(t.asked).toHaveLength(26);
  });

  test("a held read takes no turn in the queue", async () => {
    const t = setup();
    t.server.state = "down";
    for (let i = 0; i < MAX_READS; i++) void t.get(`/api/held${i}`);
    await settle();
    void t.get("/api/other");
    await settle();
    expect(t.asked).toContain("/api/other");
  });

  test("lost for minutes: one probe at a time, two timers at most, and the sign stays", async () => {
    const t = setup();
    t.server.state = "down";
    void t.get("/api/a");
    void t.get("/api/b");
    await settle();
    expect(t.probes.sent).toBe(1); // at once
    for (const [ms, sent] of [[1_000, 2], [2_000, 3], [3_000, 4], [3_000, 5]] as const) {
      await t.pass(ms);
      expect(t.probes.sent).toBe(sent);
    }
    for (let i = 0; i < 60; i++) {
      await t.pass(3_000);
      expect(t.timers.size).toBeLessThanOrEqual(2);
    }
    expect([t.probes.most, t.probes.sent]).toEqual([1, 65]);
    expect(t.signs).toEqual([true]);
    t.server.state = "up";
    await t.pass(3_000);
    expect(t.signs).toEqual([true, false]);
    expect(t.timers.size).toBe(0);
  });

  test("the network or the tab returning asks at once", async () => {
    const t = setup();
    t.server.state = "down";
    const read = t.get("/api/a");
    await t.pass(20_000);
    t.server.state = "up";
    t.comeBack();
    await settle();
    expect((await read).status).toBe(200);
    expect(t.probes.most).toBe(1);
  });

  test("a frozen probe is given up after its limit and sent again", async () => {
    const t = setup();
    t.server.state = "frozen";
    t.line.lose();
    await t.pass(PROBE_LIMIT_MS - 1);
    expect(t.probes.sent).toBe(1);
    await t.pass(1 + 1_000);
    expect([t.probes.sent, t.probes.most]).toEqual([2, 1]);
  });

  test("an aborted held read rejects at once with the reason and is never sent again", async () => {
    const t = setup();
    t.server.state = "down";
    const ctrl = new AbortController();
    const why = new Error("superseded");
    const read = t.get("/api/a", { signal: ctrl.signal }).catch((e: unknown) => e);
    await t.pass(2_000);
    ctrl.abort(why);
    expect(await read).toBe(why);
    t.server.state = "up";
    await t.pass(5_000);
    expect(t.asked).toEqual(["/api/a"]);
  });

  test("a read aborted on its way does not make the line lost", async () => {
    const t = setup();
    const ctrl = new AbortController();
    t.server.answer = () => { ctrl.abort(); throw ctrl.signal.reason; };
    await expect(t.get("/api/a", { signal: ctrl.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(t.probes.sent).toBe(0);
  });

  test("a read that keeps failing while the probe is answered gives its last error", async () => {
    const t = setup();
    let n = 0;
    t.server.answer = () => { throw new TypeError(`fault ${++n}`); };
    await expect(t.get("/api/a")).rejects.toThrow(`fault ${MAX_TRIES}`);
    expect(t.asked).toHaveLength(MAX_TRIES);
    expect(t.signs).toEqual([]);
  });

  test("the server's own errors pass at once, unchanged", async () => {
    const t = setup();
    for (const [status, body] of [[503, { error: "host is down", action: "start-host" }], [404, { error: "gone" }], [500, { error: "x" }]] as const) {
      const answer = Response.json(body, { status });
      t.server.answer = () => answer;
      expect(await t.get("/api/a")).toBe(answer);
      expect(await answer.json()).toEqual(body);
    }
    expect([t.asked.length, t.probes.sent]).toEqual([3, 0]);
  });

  test("writes, keepalive and what must fail or never ends are not held", async () => {
    const t = setup();
    t.server.state = "down";
    const calls: [RequestInfo | URL, RequestInit?][] = [
      ["/api/tasks", { method: "POST" }], ["/api/notes/1", { method: "PUT" }], ["/api/a", { keepalive: true }], ["/api/session"], ["/api/session?x=1"], ["/api/service"], ["/api/update/run"],
      ["/api/remotes/events"], ["/assets/a.js"], ["http://127.0.0.1:1/api/x"], [new Request("http://127.0.0.1:1/api/x")],
    ];
    for (const [input, init] of calls) await expect(t.get(input, init)).rejects.toThrow("Failed to fetch");
    expect([t.asked.length, t.probes.sent]).toEqual([calls.length, 0]);
  });

  test("a JSON answer cut in the middle is asked again", async () => {
    const t = setup();
    let n = 0;
    t.server.answer = () => (n++ ? Response.json({ whole: true }) : cut(JSON_TYPE));
    expect(await (await t.get("/api/a")).json()).toEqual({ whole: true });
    expect(t.asked).toHaveLength(2);
  });

  test("streams and files are handed over before they end", async () => {
    const t = setup();
    for (const headers of [{ "content-type": "text/event-stream" }, { "content-type": "application/x-ndjson" }, { "content-type": "image/png" }, { ...JSON_TYPE, "content-disposition": 'attachment; filename="a.json"' }]) {
      const open = new Response(new ReadableStream(), { headers });
      t.server.answer = () => open;
      expect(await t.get("/api/a")).toBe(open);
    }
  });
});

describe("the sign", () => {
  test("a blink shows nothing", async () => {
    const t = setup();
    t.server.state = "down";
    t.line.lose();
    await t.pass(900);
    t.server.state = "up";
    await t.pass(60_000);
    expect(t.signs).toEqual([]);
    expect(t.line.view()).toEqual({ lost: false });
  });

  test("the socket drops while the server answers: the probe ends it, no sign", async () => {
    const t = setup();
    t.line.lose();
    await t.pass(10_000);
    expect(t.signs).toEqual([]);
    expect(t.probes.sent).toBe(1);
    expect(t.timers.size).toBe(0);
  });

  const meta = (receivedAt: number, o: Partial<SyncMeta> = {}): SyncMeta =>
    ({ synced_at: new Date(receivedAt).toISOString(), synced_age_ms: 0, received_at: receivedAt, changed_at: null, error: null, warnings: [], interval_ms: 5_000, ...o });

  test("after minutes away, the old sync age is not a stall before the first answer; what the server reported still is", () => {
    expect(syncState(meta(20_000), 200_500)).toBe("ok");
    expect(syncState(meta(20_000, { synced_age_ms: 120_000 }), 200_500)).toBe("stalled");
    expect(syncState(meta(20_000, { error: "disk full" }), 200_500)).toBe("failed");
  });

  describe("on the page", () => {
    const realLocation = globalThis.location;
    let view: ReturnType<typeof spyOn<typeof line, "view">>;
    beforeEach(() => {
      globalThis.location = { hostname: "127.0.0.1", port: "5812" } as Location;
      Object.assign(getInbox(), { approvals: [], requests: [], error: null, loaded: true });
      view = spyOn(line, "view").mockReturnValue({ lost: true });
    });
    afterEach(() => {
      view.mockRestore();
      setCurrentLang("en");
      Object.assign(getInbox(), { error: null, loaded: false });
      closeManagersSocket();
      globalThis.location = realLocation;
    });
    const failed = meta(Date.now(), { error: "Failed to fetch" });

    test("the status bar says Reconnecting… in the warning tone, without Sync failed, in both languages", () => {
      const bar = () => renderToStaticMarkup(<SystemCard meta={failed} bar />).split("<dialog")[0]!; // the closed restart questions carry a red button
      expect(bar()).toContain('tabular-nums">Reconnecting…</span>');
      expect(bar()).toContain("size-3.5 flex-none text-tone-warning-fg");
      expect(bar()).not.toMatch(/Sync failed|Degraded|tone-danger/);
      setCurrentLang("id");
      expect(bar()).toContain('tabular-nums">Menyambung lagi…</span>');
      view.mockReturnValue({ lost: false });
      expect(bar()).toContain("Sinkron gagal"); // a sync the server says failed keeps its words
    });

    test("the drawer's card and the rail say it once", () => {
      // Up to the popover, whose body is drawn too once its code has been read.
      expect(renderToStaticMarkup(<SystemCard meta={failed} />).split('role="dialog"')[0]!.match(/>Reconnecting…</g)).toHaveLength(2); // the row and its tooltip
      expect(renderToStaticMarkup(<SystemCard meta={failed} rail />)).toContain('aria-label="System: Reconnecting…. Show details"');
    });

    test("the popover says what happens, never red", () => {
      const html = renderToStaticMarkup(<SystemDetails status={awayStatus()} host="up" meta={failed} now={Date.now()} engine={null} busy={false} onAction={() => {}} />);
      expect(html).toContain("up to date again by itself");
      expect(html).not.toMatch(/tone-danger|last sync failed/);
    });

    test("the top bar's chip stands in for the others below lg, and not over a chat", () => {
      const html = renderToStaticMarkup(<StatusChips meta={failed} />);
      expect(html).toContain("Reconnecting…");
      setCurrentLang("id"); // below sm the short word is seen, from sm the full one; a screen reader reads the full one, once
      const chip = renderToStaticMarkup(<StatusChips meta={failed} />);
      expect(chip).toContain('<span aria-hidden="true" class="sm:hidden">Menyambung…</span><span class="max-sm:sr-only">Menyambung lagi…</span>');
      setCurrentLang("en");
      expect(html).toContain("lg:hidden");
      expect(html).not.toMatch(/Sync failed|tone-danger/);
      const top = (path: string) => renderToStaticMarkup(<Topbar route={{ path, params: new URLSearchParams() }} range={"7d"} meta={failed} dataVersion={0} menuOpen={false} onMenu={() => {}} onSearch={() => {}} />);
      for (const path of ["/tasks", "/managers", "/managers/work", "/managers/needs-you", "/managers/brain/x"]) expect(top(path)).toContain("Reconnecting…");
      expect(top("/managers/0b9c")).not.toMatch(/Reconnecting…|Sync failed/);
    });

    test("the chip's status element is there before its text, empty and out of the row", () => {
      const EMPTY = '<span role="status" class="flex flex-none empty:absolute lg:hidden"></span>';
      const chips = (chat = false) => renderToStaticMarkup(<StatusChips meta={meta(Date.now())} chat={chat} />);
      expect(chips(true)).toBe(EMPTY); // over a chat its own strip speaks
      view.mockReturnValue({ lost: false });
      expect(chips()).toBe(EMPTY);
      view.mockReturnValue({ lost: true });
      expect(chips()).toStartWith(EMPTY.replace("</span>", "<span"));
    });
  });

  test("a chat's strip waits out a blink of the socket too", async () => {
    const restore = installTinyDom();
    const box = tinyBox();
    const root = createRoot(box);
    const waits: { ms: number; fn: () => void }[] = [];
    const Strip = ({ on }: { on: boolean }) => <p>{useLasting(on) ? "sign" : "calm"}</p>;
    const draw = (on: boolean) => flushSync(() => root.render(<Strip on={on} />));
    draw(false);
    await settle();
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms: number) => { if (ms === SIGN_AFTER_MS) waits.push({ ms, fn }); return 0; }) as never);
    try {
      draw(true);
      expect(markupOf(box)).toContain("calm");
      expect(waits).toHaveLength(1);
      flushSync(waits[0]!.fn);
      expect(markupOf(box)).toContain("sign");
      draw(false);
      expect(markupOf(box)).toContain("calm");
      draw(true);
      expect(markupOf(box)).toContain("calm"); // the next drop waits again
    } finally {
      timer.mockRestore();
      root.unmount();
      await settle();
      restore();
    }
  });

  test("the probe asks what the never-held reads ask", () => expect(PROBE_PATH).toBe("/api/session"));
});

import { describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { allowlists } from "../src/server/access.guard.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import type { KeySign } from "../src/server/keys.types.ts";
import { createManagersHub, type ManagersHub, type WsData } from "../src/server/managers.ws.ts";
import type { TermWs as Ws } from "../src/server/managers.term.ts";
import { createOutside } from "../src/server/voice.outside.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
type Frame = Record<string, unknown>;
interface FakePage { ws: Ws; got: Frame[] }

function rig(o: { off?: boolean; lang?: "en" | "id" } = {}) {
  let t = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const facts = new Map<Ws, { talk: boolean; mic: boolean; inputAt: number }>();
  const got = new Map<Ws, Frame[]>();
  const signs: KeySign[] = [];
  let opens = 0;
  const silent = new WeakSet<Ws>();
  const outside = createOutside({
    silent, off: o.off ?? false, sockets: { [Symbol.iterator]: () => got.keys() }, port: PORT,
    send: (ws, f) => got.get(ws)!.push(f as Frame), page: (ws) => facts.get(ws) ?? null,
    openDashboard: () => void opens++, lang: () => o.lang ?? "en", now: () => t,
    later: (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return () => { timers = timers.filter((y) => y !== x); }; },
  });
  const line = { sign: (s: KeySign) => void signs.push(s) };
  outside.attach(line);
  const page = (data: Partial<WsData> = { own: true }, f: { talk?: boolean; mic?: boolean; inputAt?: number } = {}): FakePage => {
    const ws = { readyState: 1, data: { hello: true, ...data } } as unknown as Ws;
    got.set(ws, []);
    facts.set(ws, { talk: false, mic: false, inputAt: 0, ...f });
    return { ws, got: got.get(ws)! };
  };
  const wait = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((x) => x !== next);
      t = next.at;
      next.fn();
    }
    t = end;
  };
  const key = (id: "dictate" | "conversation" = "dictate", down = true) => outside.event({ ev: "key", id, down });
  const tap = () => (key(), key("dictate", false));
  const shows = (on = true) => outside.event({ ev: "sign", on });
  const answer = (p: FakePage, state: "on" | "paused" | "off" | "blocked" | "none", say?: string, press = lastPress(p)) =>
    outside.onFrame(p.ws, { type: "vkeyed", press, state, say });
  return { outside, silent, page, wait, key, tap, shows, answer, signs, line, opens: () => opens, timers: () => timers.length };
}
const downs = (p: FakePage) => p.got.filter((f) => f.type === "vkey" && f.down === true);
const losts = (p: FakePage) => p.got.filter((f) => f.lost === true);
const beats = (p: FakePage) => p.got.filter((f) => f.type === "vbeat");
const lastPress = (p: FakePage) => String(downs(p).at(-1)?.press);

/** One page, recording with its sign shown. */
function recording() {
  const r = rig();
  const p = r.page();
  r.key();
  r.answer(p, "on", "Recording");
  r.shows();
  return { ...r, p };
}

describe("which page", () => {
  test("a press reaches one page: the talking one, else the one used last", () => {
    const r = rig();
    const [a, b] = [r.page({ own: true }, { inputAt: 5 }), r.page({ own: true }, { inputAt: 9 })];
    r.key();
    expect([a.got.length, downs(b).length]).toEqual([0, 1]);
    const s = rig();
    const [talks, recent] = [s.page({ own: true }, { talk: true }), s.page({ own: true }, { inputAt: 9 })];
    s.key("conversation");
    expect([downs(talks).length, recent.got.length]).toEqual([1, 0]);
  });

  test("the dictate key goes to the page that dictates, not the one used later", () => {
    const r = rig();
    const [dictates, later] = [r.page({ own: true }, { mic: true, inputAt: 5 }), r.page({ own: true }, { inputAt: 9 })];
    r.tap();
    expect([downs(dictates).length, later.got.length]).toEqual([1, 0]);
  });

  test("with a conversation and a dictation open, each key goes to its own page", () => {
    for (const [action, at] of [["dictate", 1], ["conversation", 0]] as const) {
      const r = rig();
      const pages = [r.page({ own: true }, { talk: true, inputAt: 9 }), r.page({ own: true }, { mic: true, inputAt: 5 })];
      r.key(action);
      expect(pages.map((p) => downs(p).length)).toEqual(at === 0 ? [1, 0] : [0, 1]);
    }
  });

  test("a tunnelled page and a phone are not picked: the dashboard opens once, the key's up is ignored", () => {
    const r = rig();
    const others = [r.page({ hostPort: 6000 }), r.page({ own: false, hostPort: PORT }), r.page({ own: true, hello: false })];
    r.tap();
    expect(r.opens()).toBe(1);
    expect(r.signs).toEqual([{ kind: "note", text: "Opening the dashboard. Press again." }]);
    r.wait(4000);
    r.tap();
    expect([r.opens(), r.signs.length]).toEqual([1, 2]);
    expect(others.flatMap((p) => p.got)).toEqual([]);
    r.wait(6000);
    expect(r.signs.at(-1)).toEqual({ kind: "off" });
    r.tap();
    expect(r.opens()).toBe(2);
  });

  test("own unknown counts when the Host port is the dashboard's", () => {
    const r = rig();
    const p = r.page({ hostPort: PORT });
    r.tap();
    expect(p.got.map((f) => f.down)).toEqual([true, false]);
    expect(p.got[1]!.press).toBe(p.got[0]!.press);
    expect(r.opens()).toBe(0);
  });
});

describe("a page that does not answer", () => {
  test("it is skipped from the next press on, until anything is heard from it", () => {
    const r = rig();
    const [dead, live] = [r.page({ own: true }, { mic: true, inputAt: 9 }), r.page({ own: true }, { inputAt: 1 })];
    r.tap();
    r.wait(1500);
    expect(r.signs.at(-1)).toEqual({ kind: "note", text: "The dashboard did not answer. Reload it." });
    r.tap();
    expect([downs(dead).length, downs(live).length]).toEqual([1, 1]);
    r.answer(live, "off");
    r.silent.delete(dead.ws); // as managers.ws.ts does on a message
    r.tap();
    expect([downs(dead).length, downs(live).length, r.opens()]).toEqual([2, 1, 0]);
  });

  test("the only page is silent: the dashboard opens and the note says so, at most once in 5 s", () => {
    const r = rig();
    const p = r.page();
    r.tap();
    r.wait(1500);
    for (const [ms, opens] of [[0, 1], [4000, 1], [1000, 2]] as const) {
      r.wait(ms);
      r.tap();
      expect([downs(p).length, r.opens(), r.signs.at(-1)]).toEqual([1, opens, { kind: "note", text: "Opening the dashboard. Press again." }]);
    }
  });
});

describe("sign and beats", () => {
  test("beats every 2 s while the sign shows; the sign gone ends the recording", () => {
    const r = recording();
    expect(r.signs).toEqual([{ kind: "on", text: "Recording" }]);
    r.wait(4000);
    expect(beats(r.p).length).toBe(3);
    r.shows(false);
    expect(losts(r.p)).toEqual([{ type: "vkey", press: lastPress(r.p), action: "dictate", down: false, lost: true }]);
    r.wait(10_000);
    expect(beats(r.p).length).toBe(3);
    expect(r.timers()).toBe(0);
  });

  test("an `on` that no sign confirms is ended", () => {
    const r = rig();
    const p = r.page();
    r.key();
    r.answer(p, "on");
    r.wait(1500);
    expect([losts(p).length, beats(p).length]).toEqual([1, 0]);
    expect(r.signs.at(-1)).toEqual({ kind: "off" });
  });

  test("no answer in 1.5 s: lost, a note in the owner's language, a late answer is ignored", () => {
    const r = rig({ lang: "id" });
    const p = r.page();
    r.key();
    r.wait(1500);
    expect(losts(p).length).toBe(1);
    expect(r.signs).toEqual([{ kind: "note", text: "Dashboard tidak menjawab. Muat ulang halamannya." }]);
    r.answer(p, "on");
    expect(r.signs.length).toBe(1);
    r.key("dictate", false);
    expect(p.got.length).toBe(2);
  });

  test("paused keeps its note; a refusal shows for 6 s; a newer sign cancels the pending off", () => {
    const r = recording();
    r.answer(r.p, "paused", "Paused");
    r.wait(20_000);
    expect(r.signs.at(-1)).toEqual({ kind: "note", text: "Paused" });
    r.answer(r.p, "blocked", `Mic\n${"x".repeat(100)}`);
    expect(r.signs.at(-1)!.text).toBe(`Mic${"x".repeat(77)}`);
    r.wait(5000);
    r.key();
    r.answer(r.p, "on");
    r.shows();
    r.wait(2000);
    expect(r.signs.at(-1)!.kind).toBe("on");
    r.answer(r.p, "none");
    expect(r.signs.at(-1)).toEqual({ kind: "off" });
  });
});

describe("ending", () => {
  test("locked and stop end it; keys do nothing while locked", () => {
    for (const ev of [{ ev: "locked", locked: true }, { ev: "stop" }] as const) {
      const r = recording();
      r.outside.event(ev);
      expect([losts(r.p).length, r.signs.at(-1)!.kind, r.timers()]).toEqual([1, "off", 0]);
    }
    const r = rig();
    const p = r.page();
    r.outside.event({ ev: "locked", locked: true });
    r.tap();
    expect([p.got.length, r.opens()]).toEqual([0, 0]);
    r.outside.event({ ev: "locked", locked: false });
    r.key();
    expect(downs(p).length).toBe(1);
  });

  test("the page closes: sign off, nothing sent anywhere", () => {
    const r = recording();
    const other = r.page();
    const before = r.p.got.length;
    r.outside.leave(r.p.ws);
    r.wait(10_000);
    expect([r.p.got.length, other.got.length, r.signs.at(-1)!.kind]).toEqual([before, 0, "off"]);
  });

  test("the listener goes or is replaced", () => {
    const r = recording();
    r.outside.attach(null);
    expect([losts(r.p).length, r.timers()]).toEqual([1, 0]);
    const old: KeySign[] = [], fresh: KeySign[] = [];
    r.outside.attach({ sign: (s) => void old.push(s) });
    r.outside.attach({ sign: (s) => void fresh.push(s) });
    r.key();
    r.answer(r.p, "on");
    expect([old.length, fresh.length]).toEqual([0, 1]);
  });

  test("a second tap goes to the same page with a new id; only the newest is heard", () => {
    const r = recording();
    r.page({ own: true }, { talk: true });
    const first = lastPress(r.p);
    r.key();
    const second = lastPress(r.p);
    expect(second).not.toBe(first);
    expect(downs(r.p).length).toBe(2);
    r.answer(r.p, "off", undefined, first);
    expect(r.signs.at(-1)!.kind).toBe("on");
    r.answer(r.p, "off");
    r.wait(10_000);
    expect([losts(r.p).length, r.signs.at(-1)!.kind, r.timers()]).toEqual([0, "off", 0]);
  });

  test("an unanswered second tap ends what the first began", () => {
    const r = recording();
    r.key();
    r.shows(false);
    expect(losts(r.p).map((f) => f.press)).toEqual([lastPress(r.p)]);
  });

  test("`off` sent by the page itself clears", () => {
    const r = recording();
    r.answer(r.p, "off");
    expect([r.signs.at(-1)!.kind, r.timers()]).toEqual(["off", 0]);
  });

  test("bad vkeyed frames are ignored", () => {
    const r = recording();
    const other = r.page();
    const press = lastPress(r.p);
    const n = r.signs.length;
    r.outside.onFrame(r.p.ws, { type: "vkeyed", press: "nope", state: "off" });
    r.outside.onFrame(r.p.ws, { type: "vkeyed", press, state: "what" as never });
    r.outside.onFrame(r.p.ws, { type: "vkeyed", press, state: "off", say: 3 as never });
    r.outside.onFrame(other.ws, { type: "vkeyed", press, state: "off" });
    expect(r.signs.length).toBe(n);
  });

  test("`open` opens the dashboard, `taken` does nothing", () => {
    const r = rig();
    r.outside.event({ ev: "taken", id: "dictate", why: "app" });
    expect([r.opens(), r.signs.length]).toEqual([0, 0]);
    r.outside.event({ ev: "open" });
    expect(r.opens()).toBe(1);
  });

  test("stop() leaves no timer; a read-only dashboard does nothing", () => {
    const r = recording();
    r.key();
    r.outside.stop();
    r.key();
    expect(r.timers()).toBe(0);
    const s = rig({ off: true });
    const p = s.page();
    s.tap();
    s.outside.event({ ev: "open" });
    expect([p.got.length, s.opens(), s.signs.length]).toEqual([0, 0, 0]);
  });
});

/** A dashboard's hub behind a real server, with this computer's key listener. */
function realHub() {
  const token = "t".repeat(64);
  let hub!: ManagersHub;
  const server = Bun.serve<WsData>({
    port: 0, hostname: "127.0.0.1",
    fetch: (req, srv) => gatedFetch((r, s) => hub.upgrade(r, s) ?? new Response(null), access)(req, srv as unknown as Server<unknown>),
    websocket: { open: (ws) => hub.websocket.open!(ws), message: (ws, m) => hub.websocket.message!(ws, m), close: (ws, c, r) => hub.websocket.close!(ws, c, r) },
  });
  const port = server.port!;
  let opens = 0;
  const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", port);
  hub = createManagersHub({ readOnly: false, token, access }, port,
    { subscribe: (() => () => {}) as never, openDashboard: () => void opens++ });
  const signs: KeySign[] = [];
  let heard = () => {};
  const until = async (ok: () => boolean) => {
    while (!ok()) await new Promise<void>((r) => (heard = r));
  };
  hub.outside.attach({ sign: (s) => (signs.push(s), heard()) });
  const connect = (page: string) => {
    const frames: Frame[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/managers/ws`, { headers: { origin: `http://127.0.0.1:${port}` } } as never);
    ws.onmessage = (e) => (frames.push(JSON.parse(String(e.data))), heard());
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token, page }));
    return { ws, frames, say: (f: Frame) => ws.send(JSON.stringify(f)), downs: () => frames.filter((f) => f.type === "vkey" && f.down === true) };
  };
  return { hub, signs, until, connect, opens: () => opens, stop: () => { hub.stop(); server.stop(true); } };
}

test("the hub: a page that did not answer is chosen again after its late answer", async () => {
  const { hub, signs, until, connect, stop } = realHub();
  const [slow, other] = [connect("p1"), connect("p2")];
  const key = () => hub.outside.event({ ev: "key", id: "dictate", down: true });
  /** Everything it said before was taken; `ping` only for a page that may speak. */
  const taken = async (p: typeof slow) => {
    const n = p.frames.length;
    p.say({ type: "ping" });
    await until(() => p.frames.slice(n).some((f) => f.type === "pong"));
  };
  try {
    await until(() => [slow, other].every((p) => p.frames.some((f) => f.type === "changed")));
    slow.say({ type: "vpage", audio: true, visible: true, input: true, talk: false, mic: true });
    other.say({ type: "vpage", audio: true, visible: true, input: true, talk: false });
    for (const p of [slow, other]) await taken(p); // `until` wakes one waiter
    key();
    await until(() => signs.at(-1)?.kind === "note");
    expect([slow.downs().length, other.downs().length]).toEqual([1, 0]);
    key();
    await until(() => other.downs().length === 1);
    slow.say({ type: "vkeyed", press: slow.downs()[0]!.press, state: "on" }); // of a press that is over
    await Bun.sleep(50);
    other.say({ type: "vkeyed", press: other.downs()[0]!.press, state: "off" });
    await until(() => signs.at(-1)?.kind === "off");
    key();
    await until(() => slow.downs().length === 2);
    expect([other.downs().length, signs.map((s) => s.kind)]).toEqual([1, ["note", "off"]]);
  } finally {
    for (const p of [slow, other]) p.ws.close();
    stop();
  }
});

test("the hub: a key reaches one page on a real socket, its answer makes the sign, closing clears it", async () => {
  const { hub, signs, until, connect, opens, stop } = realHub();
  const { ws, frames, say } = connect("p1");
  try {
    await until(() => frames.some((f) => f.type === "changed"));
    // As every page does once it is connected; one that says nothing of its voice (a terminal's own window) gets no key.
    say({ type: "vpage", audio: true, visible: true, input: true, talk: false });
    say({ type: "ping" });
    await until(() => frames.some((f) => f.type === "pong"));
    hub.outside.event({ ev: "key", id: "dictate", down: true });
    await until(() => frames.some((f) => f.type === "vkey"));
    ws.send(JSON.stringify({ type: "vkeyed", press: frames.find((f) => f.type === "vkey")!.press, state: "on", say: "Rec" }));
    await until(() => signs.length === 1);
    hub.outside.event({ ev: "sign", on: true });
    await until(() => frames.some((f) => f.type === "vbeat"));
    ws.close();
    await until(() => signs.length === 2);
    expect(signs).toEqual([{ kind: "on", text: "Rec" }, { kind: "off" }]);
    expect(opens()).toBe(0);
  } finally {
    ws.close();
    stop();
  }
});

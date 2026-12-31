import { afterEach, describe, expect, test } from "bun:test";
import { isTerminalWindow, readTerminalAddress, terminalWindowHref } from "../src/web/lib/terminal.window.address.ts";
import { holdTerminal, readTerminalMessage, terminalLock, type PlaceEnv } from "../src/web/lib/terminal.window.ts";

const AT = { root: "p1", shell: "s1" };
const WAIT = 40;
const settle = (ms = 5) => Bun.sleep(ms);

/** Web Locks as the browser has them, for one name: a queue, `ifAvailable`, `signal` and `steal`. */
function fakeLocks() {
  type Holder = { fail: (e: Error) => void };
  let holder: Holder | null = null;
  const queue: (() => void)[] = [];
  const names: string[] = [];
  const request = ((name: string, o: LockOptions, fn: (lock: Lock | null) => unknown) => new Promise<unknown>((resolve, reject) => {
    names.push(name);
    const grant = () => {
      const mine: Holder = { fail: reject };
      holder = mine;
      void Promise.resolve(fn({ name, mode: "exclusive" })).then((v) => { if (holder === mine) { holder = null; queue.shift()?.(); } resolve(v); });
    };
    if (o.steal) { holder?.fail(new DOMException("stolen", "AbortError")); return grant(); }
    if (!holder) return grant();
    if (o.ifAvailable) return resolve(Promise.resolve(fn(null)));
    queue.push(grant);
    o.signal?.addEventListener("abort", () => { const i = queue.indexOf(grant); if (i >= 0) { queue.splice(i, 1); reject(o.signal!.reason); } });
  })) as unknown as LockManager["request"];
  return { locks: { request }, names, held: () => holder !== null };
}

const channels: BroadcastChannel[] = [];
afterEach(() => { for (const c of channels.splice(0)) c.close(); });
let room = 0;
/** The windows of one browser: one set of locks and one channel. `deaf`: that window hangs and hears nothing. */
function browser(locks: PlaceEnv["locks"] | null = undefined) {
  const own = fakeLocks();
  const name = `cm-test-${room++}`;
  const heard: unknown[] = [];
  const join = () => { const c = new BroadcastChannel(name); channels.push(c); return c; };
  const ear = join();
  ear.onmessage = (e) => heard.push(e.data);
  const open = ({ deaf = false, address = AT } = {}) => {
    let closed = 0;
    const channel = join();
    const w = holdTerminal(address, { locks: locks === null ? undefined : (locks ?? own.locks), channel: deaf ? { postMessage: (m) => channel.postMessage(m), addEventListener: () => {} } : channel, close: () => void closed++, letGoMs: WAIT });
    return { ...w, closed: () => closed };
  };
  return { ...own, open, heard, say: (m: unknown) => ear.postMessage(m) };
}

describe("the address", () => {
  test("is written and read back, also with odd characters", () => {
    expect(terminalWindowHref(AT)).toBe("#/terminal?root=p1&shell=s1&pop=1");
    const odd = { root: "a&b=c d", shell: "é#1?" };
    expect(readTerminalAddress(terminalWindowHref(odd))).toEqual(odd);
  });
  test("a missing or broken part names no terminal, but the page is still the window's", () => {
    for (const hash of ["#/terminal", "#/terminal?", "#/terminal?root=p1&pop=1", "#/terminal?shell=s1", "#/terminal?root=&shell=s1", "#/terminal?%E0%A4%A&&&="]) {
      expect([hash, isTerminalWindow(hash), readTerminalAddress(hash)]).toEqual([hash, true, null]);
    }
  });
  test("the app's own addresses are not the window's", () => {
    for (const hash of ["", "#/", "#/terminals", "#/workspace?root=p1&shell=s1", "#/workspace?x=#/terminal?"]) expect([hash, isTerminalWindow(hash), readTerminalAddress(hash)]).toEqual([hash, false, null]);
  });
});

test("a message of another shape is no message", () => {
  for (const type of ["here", "back", "show"]) expect(readTerminalMessage({ type, ...AT })).toEqual({ type, ...AT } as never);
  for (const bad of [null, undefined, "back", 1, [], {}, { type: "back" }, { type: "close", ...AT }, { type: "back", root: 1, shell: "s1" }]) expect(readTerminalMessage(bad)).toBeNull();
});

describe("who has the terminal", () => {
  test("the window takes the lock and says so", async () => {
    const b = browser();
    const w = b.open();
    await settle();
    expect([w.place(), b.names, b.heard]).toEqual(["mine", [terminalLock(AT)], [{ type: "here", ...AT }]]);
    expect(terminalLock(AT)).toBe("cm-term:p1:s1");
  });
  test("a second window says it is elsewhere; Use it here moves it there, and the first closes", async () => {
    const b = browser();
    const first = b.open();
    await settle();
    const second = b.open();
    await settle();
    expect([first.place(), second.place()]).toEqual(["mine", "elsewhere"]);
    await second.useHere();
    await settle();
    expect([first.place(), first.closed(), second.place(), second.closed()]).toEqual(["elsewhere", 1, "mine", 0]); // the browser kept the first open: it tells where the terminal is
  });
  test("a window that does not answer loses it after the wait, and says so", async () => {
    const b = browser();
    const first = b.open({ deaf: true });
    await settle();
    const second = b.open();
    await settle();
    const from = performance.now();
    await Promise.all([second.useHere(), second.useHere()]); // pressed twice
    expect(performance.now() - from).toBeGreaterThanOrEqual(WAIT - 2);
    await settle();
    expect([first.place(), second.place(), b.names.length]).toEqual(["elsewhere", "mine", 4]);
  });
  test("Bring it back lets go of the lock before it closes; where the window stays it says so", async () => {
    const b = browser();
    const w = b.open();
    await settle();
    w.bringBack();
    w.bringBack();
    await settle();
    expect([w.place(), w.closed(), b.held()]).toEqual(["back", 1, false]);
  });
  test("the dashboard asks for it back over the channel; a message for another terminal or of another shape does nothing", async () => {
    const b = browser();
    const w = b.open();
    await settle();
    for (const m of [{ type: "back", root: "p1", shell: "s2" }, { type: "back", root: "p2", shell: "s1" }, "back", { type: "show", ...AT }]) b.say(m);
    await settle(20);
    expect(w.place()).toBe("mine");
    b.say({ type: "back", ...AT });
    await settle(20);
    expect([w.place(), w.closed(), b.held()]).toEqual(["back", 1, false]);
  });
  test("without Web Locks, or where the browser refuses them, the window works all the same", async () => {
    const none = browser(null).open();
    const refused = browser({ request: (() => Promise.reject(new DOMException("no", "SecurityError"))) as never }).open();
    await settle();
    expect([none.place(), refused.place()]).toEqual(["mine", "mine"]);
    none.bringBack();
    expect([none.place(), none.closed()]).toEqual(["back", 1]);
  });
});

// A file upload that waits out a cut goes on as soon as the page knows the line is back: when the next request goes out.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createLine, line, SIGN_AFTER_MS } from "../src/web/lib/line.ts";
import { uploadFile } from "../src/web/lib/workspace.attach.ts";

/** Well under the first backoff (1 s): what has not been sent by now is still waiting. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

class Xhr {
  static sent: Xhr[] = [];
  status = 0;
  responseText = "";
  upload: { onprogress?: (e: { loaded: number }) => void } = {};
  onerror = () => {};
  onload = () => {};
  open() {}
  setRequestHeader() {}
  abort() {}
  send() { Xhr.sent.push(this); }
  answer(status: number, body: unknown) { this.status = status; this.responseText = JSON.stringify(body); this.onload(); }
}

/** An event target that knows how many listen. */
function target() {
  const heard = new Map<string, Set<() => void>>();
  return {
    visibilityState: "visible",
    addEventListener: (type: string, fn: () => void) => void (heard.get(type) ?? heard.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: () => void) => void heard.get(type)?.delete(fn),
    emit: (type: string) => { for (const fn of [...(heard.get(type) ?? [])]) fn(); },
    count: () => [...heard.values()].reduce((n, s) => n + s.size, 0),
  };
}

const real = { window: globalThis.window, document: globalThis.document, XMLHttpRequest: globalThis.XMLHttpRequest };
let page: ReturnType<typeof target>;
let doc: ReturnType<typeof target>;
let cable: ReturnType<typeof fakeLine>;
let spies: { mockRestore: () => void }[] = [];

/** The real line logic on a hand-run probe and timers, standing in for the page's own `line`. */
function fakeLine() {
  let up = true;
  let now = 0;
  let listening = 0;
  let again = () => {};
  const timers = new Map<object, { fn: () => void; ms: number }>();
  const own = createLine({
    send: () => (up ? Promise.resolve(new Response()) : Promise.reject(new TypeError("Failed to fetch"))),
    timers: { set: (fn, ms) => { const h = {}; timers.set(h, { fn, ms }); return h; }, clear: (h) => void timers.delete(h as object) },
    now: () => ++now,
    onReturn: (fn) => { again = fn; return () => {}; },
  });
  return {
    view: own.view,
    on: (cb: () => void) => { listening++; const off = own.on(cb); return () => { listening--; off(); }; },
    listening: () => listening,
    /** Lost for long enough that the sign shows. */
    async lose() {
      up = false;
      own.lose();
      await settle();
      for (const [h, t] of timers) if (t.ms === SIGN_AFTER_MS) { timers.delete(h); t.fn(); }
    },
    async comeBack() { up = true; again(); await settle(); },
  };
}

beforeEach(() => {
  Xhr.sent = [];
  page = target();
  doc = target();
  cable = fakeLine();
  Object.assign(globalThis, { window: page, document: doc, XMLHttpRequest: Xhr });
  spies = [spyOn(line, "view").mockImplementation(() => cable.view()), spyOn(line, "on").mockImplementation((cb) => cable.on(cb))];
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  Object.assign(globalThis, real);
});

function start() {
  const stop = new AbortController();
  const waiting: boolean[] = [];
  const done = uploadFile(new File(["hello"], "a.txt"), { rootId: "r" }, "token", () => {}, { signal: stop.signal, onWaiting: (w) => waiting.push(w) });
  return { done, stop, waiting };
}
const last = () => Xhr.sent.at(-1)!;
const cut = async () => { last().onerror(); await settle(); };
const finish = () => last().answer(201, { path: "uploads/a.txt" });

test("a shown loss that ends sends the next part at once, each time, and the first progress ends the waiting text", async () => {
  const up = start();
  await settle();
  for (const sent of [2, 3]) {
    await cable.lose();
    await cut();
    expect(Xhr.sent.length).toBe(sent - 1); // lost, and saying so wakes nothing
    await cable.comeBack();
    expect(Xhr.sent.length).toBe(sent);
  }
  last().upload.onprogress!({ loaded: 1 });
  expect(up.waiting).toEqual([true, false]);
  finish();
  expect(await up.done).toEqual({ path: "uploads/a.txt" });
  expect([cable.listening(), page.count(), doc.count()]).toEqual([0, 0, 0]);
});

test("three files attached in one cut each wait for the line, and all arrive", async () => {
  const ups = [start(), start(), start()];
  await settle();
  await cable.lose();
  for (let i = 0; i < 3; i++) await cut();
  expect(ups.map((up) => up.waiting)).toEqual([[true], [true], [true]]);
  expect(Xhr.sent.length).toBe(3);
  await cable.comeBack();
  for (let i = 0; i < 3; i++) { finish(); await settle(); }
  expect(await Promise.all(ups.map((up) => up.done))).toEqual(Array(3).fill({ path: "uploads/a.txt" }));
  expect(Xhr.sent.length).toBe(6);
});

for (const [status, body] of [[502, {}], [409, { received: 0 }]] as const) {
  test(`a ${status} on a good line waits out its backoff`, async () => {
    const up = start();
    await settle();
    last().answer(status, body);
    await settle();
    expect(Xhr.sent.length).toBe(1);
    await Bun.sleep(1_100);
    expect(Xhr.sent.length).toBe(2);
    finish();
    await up.done;
  });
}

test("the network's return still sends at once", async () => {
  const up = start();
  await settle();
  await cut();
  page.emit("online");
  await settle();
  expect(Xhr.sent.length).toBe(2);
  finish();
  await up.done;
});

test("cancelled during the pause: nothing is left listening and the line's return sends nothing", async () => {
  const up = start();
  await settle();
  await cable.lose();
  await cut();
  up.stop.abort();
  await expect(up.done).rejects.toThrow();
  expect([cable.listening(), page.count(), doc.count()]).toEqual([0, 0, 0]);
  await cable.comeBack();
  expect(Xhr.sent.length).toBe(1);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { openSession } from "../src/browser/browser.session.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import type { BrokerOptions } from "../src/server/browser.broker.ts";
import { toUpstream } from "../src/server/browser.input.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, start, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// bnav on the real hub socket over the fake agent-browser: back, forward, reload and goto for the socket that may
// drive the session, refused for the rest, bnavres for the sender, bstate.loading while a command runs.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  await Bun.sleep(50);
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const hub = (b: BrokerOptions = {}, deps: BrowserDeps = rig.deps) => start({ hub: { browser: { deps: () => deps, scanMs: 50, reapMs: SLOW, ...b } } });
type Frame = Record<string, unknown>;
type Client = Awaited<ReturnType<typeof client>>;
const navCalls = (verb: string) => rig.fake.calls().filter((c) => c.argv.includes(verb) && c.argv.includes("--session")).length;
const states = (c: Client) => c.frames.filter((f: Frame) => f.type === "bstate") as Frame[];

/** A session the owner took over, watched by one client. */
async function owned(b: BrokerOptions = {}) {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller("abcdef123456"), rig.deps);
  const c = await client(hub(b));
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await c.wait("bstate");
  c.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  return { s, c };
}

test("the holder goes back, forward, reload and to a URL; each is answered with bnavres ok", async () => {
  const { s, c } = await owned();
  let n = 0;
  for (const action of ["back", "forward", "reload"]) {
    c.send({ type: "bnav", id: s.id, action });
    await c.wait("bnavres", ++n);
    expect(navCalls(action)).toBe(1);
  }
  c.send({ type: "bnav", id: s.id, action: "goto", url: `${site.url}/` });
  await c.wait("bnavres", ++n);
  const res = c.frames.filter((f: Frame) => f.type === "bnavres");
  expect(res).toEqual(Array(4).fill({ type: "bnavres", id: s.id, ok: true }));
  const open = rig.fake.calls().filter((x) => x.argv.includes("open")).at(-1)!;
  expect(open.argv.slice(-1)[0]).toBe(`${site.url}/`);
});

test("a socket without the page's control is refused: no command runs", async () => {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller("abcdef123456"), rig.deps);
  const c = await client(hub());
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await c.wait("bstate");
  c.send({ type: "bnav", id: s.id, action: "reload" }); // the agent still has control
  const [r] = await c.wait("bnavres");
  expect(r).toMatchObject({ ok: false, error: expect.stringContaining("take over") });
  expect(navCalls("reload")).toBe(0);
});

test("a bad action or URL is refused: javascript:, file:, data:, too long, missing", async () => {
  const { s, c } = await owned();
  const bad: Frame[] = [
    { action: "sideways" },
    { action: "goto" },
    { action: "goto", url: "javascript:alert(1)" },
    { action: "goto", url: "file:///etc/passwd" },
    { action: "goto", url: "data:text/html,hi" },
    { action: "goto", url: `https://example.com/${"a".repeat(2048)}` },
    { action: "goto", url: 5 },
  ];
  for (const b of bad) c.send({ type: "bnav", id: s.id, ...b });
  await c.wait("bnavres", bad.length);
  const res = c.frames.filter((f: Frame) => f.type === "bnavres");
  expect(res).toHaveLength(bad.length);
  for (const r of res) expect(r).toMatchObject({ id: s.id, ok: false, error: expect.any(String) });
  expect(rig.fake.calls().filter((x) => x.argv.includes("open") && x.argv.some((a) => /^(javascript|file|data):/.test(a)))).toHaveLength(0);
});

test("bstate.loading is true while the command runs and false after", async () => {
  const { s, c } = await owned();
  rig.fake.setKnobs({ navMs: 400 });
  c.send({ type: "bnav", id: s.id, action: "reload" });
  await until(() => states(c).some((f) => f.loading === true));
  expect(c.frames.some((f: Frame) => f.type === "bnavres")).toBe(false);
  await c.wait("bnavres");
  expect(states(c).at(-1)?.loading).toBe(false);
});

test("one command at a time per session: a second one meanwhile is refused as busy", async () => {
  const { s, c } = await owned();
  rig.fake.setKnobs({ navMs: 400 });
  c.send({ type: "bnav", id: s.id, action: "reload" });
  c.send({ type: "bnav", id: s.id, action: "back" });
  await c.wait("bnavres", 2);
  const res = c.frames.filter((f: Frame) => f.type === "bnavres");
  expect(res[0]).toMatchObject({ ok: false, error: expect.stringContaining("busy") });
  expect(res[1]).toMatchObject({ ok: true });
  expect(navCalls("back")).toBe(0);
  expect(navCalls("reload")).toBe(1);
});

test("a command that fails or runs past the timeout ends with ok:false and loading false", async () => {
  const { s, c } = await owned({ navMs: 150 });
  rig.fake.setKnobs({ navFail: "page crashed" });
  c.send({ type: "bnav", id: s.id, action: "reload" });
  expect((await c.wait("bnavres"))[0]).toMatchObject({ ok: false, error: expect.stringContaining("page crashed") });
  const SLOW_PAGE_MS = 600;
  rig.fake.setKnobs({ navMs: SLOW_PAGE_MS });
  c.send({ type: "bnav", id: s.id, action: "forward" });
  const res = await c.wait("bnavres", 2);
  expect(res[1]).toMatchObject({ ok: false, error: expect.stringContaining("timed out") });
  expect(states(c).at(-1)?.loading).toBe(false);
  await until(() => navCalls("forward") === 1 && rig.fake.calls().length > 0);
  await Bun.sleep(SLOW_PAGE_MS); // the timed-out CLI call still runs in the fake: let it end before the HOME goes
});

test("a right-button mouse event passes through unchanged", () => {
  const ev = { type: "input_mouse", eventType: "mousePressed", x: 4, y: 9, button: "right", clickCount: 1, modifiers: 0 };
  expect(toUpstream(ev)).toEqual([{ ...ev, deltaX: undefined, deltaY: undefined }]);
});

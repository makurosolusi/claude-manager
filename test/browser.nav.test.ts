import { afterEach, beforeEach, expect, test } from "bun:test";
import { openSession } from "../src/browser/browser.session.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { realRunner } from "../src/browser/browser.runner.ts";
import { slowBinary } from "./browser/slow.ab";
import type { BrokerOptions } from "../src/server/browser.broker.ts";
import { createNav, NAV_TIMEOUT_MS } from "../src/server/browser.nav.ts";
import { PAGE_LOAD_MS, PAGE_PARSE_MS } from "../src/browser/browser.goto.ts";
import type { TermWs } from "../src/server/managers.term.ts";
import { toUpstream } from "../src/server/browser.input.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, phone, start, until } from "./managers.term.fixture.ts";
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
  for (const fn of cleanups.splice(0).reverse()) await fn(); // the hub's own waits for its `stream disable` calls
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

test("a goto to a page that is parsed but still loading is ok; a refused address is the same error, tried once", async () => {
  const { id } = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller("abcdef123456"), rig.deps);
  const sent: Frame[] = [];
  let failure = "✗ Timed out after 5000ms waiting for load state 'load'\n";
  let opens = 0;
  const run: BrowserDeps["run"] = async (argv, stdin) => {
    const r = await rig.deps.run(argv, stdin);
    if (!argv.includes("open")) return r;
    opens++;
    return { code: 1, out: "", err: failure };
  };
  const nav = createNav({ send: (_ws, f) => void sent.push(f as Frame), run: () => run, gate: () => null, setLoading: () => {} });
  await nav({} as TermWs, { id, action: "goto", url: `${site.url}/login` });
  failure = "✗ Navigation failed: net::ERR_CONNECTION_REFUSED\n";
  await nav({} as TermWs, { id, action: "goto", url: `${site.url}/login` });
  expect(sent).toEqual([
    { type: "bnavres", id, ok: true },
    { type: "bnavres", id, ok: false, error: "✗ Navigation failed: net::ERR_CONNECTION_REFUSED" },
  ]);
  expect(opens).toBe(2);
});

test("a goto's calls fit in the address bar's limit: one open, one wait, and their page limits together are under it", async () => {
  const { id } = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller("abcdef123456"), rig.deps);
  const limits: number[] = [];
  let opens = 0;
  const run: BrowserDeps["run"] = async (argv, stdin, opts) => {
    const r = await rig.deps.run(argv, stdin);
    if (argv.includes("wait")) limits.push(Number(argv[argv.indexOf("--timeout") + 1]));
    if (!argv.includes("open")) return r;
    opens++;
    limits.push(opts!.pageTimeoutMs!);
    return { code: 1, out: "", err: "✗ Timed out after 5000ms waiting for the page to start navigating\n" };
  };
  const nav = createNav({ send: () => {}, run: () => run, gate: () => null, setLoading: () => {} });
  await nav({} as TermWs, { id, action: "goto", url: `${site.url}/login` });
  expect([opens, limits]).toEqual([1, [PAGE_LOAD_MS, PAGE_PARSE_MS]]);
  expect(PAGE_LOAD_MS + PAGE_PARSE_MS).toBeLessThan(NAV_TIMEOUT_MS);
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
  rig.fake.setKnobs({ navMs: 600 });
  c.send({ type: "bnav", id: s.id, action: "forward" });
  const res = await c.wait("bnavres", 2);
  expect(res[1]).toMatchObject({ ok: false, error: expect.stringContaining("timed out") });
  expect(states(c).at(-1)?.loading).toBe(false);
  // The timed-out CLI call still runs: the session stays busy until it ended, then takes a new one.
  c.send({ type: "bnav", id: s.id, action: "back" });
  expect((await c.wait("bnavres", 3))[2]).toMatchObject({ ok: false, error: expect.stringContaining("busy") });
  rig.fake.setKnobs({});
  let tries = 0;
  await until(() => {
    if (c.frames.filter((f: Frame) => f.type === "bnavres").at(-1)?.ok === true) return true;
    if (tries++ % 5 === 0) c.send({ type: "bnav", id: s.id, action: "back" });
    return false;
  });
  expect(navCalls("back")).toBe(1);
});

test("an error line is short and carries no URL credentials or local paths", async () => {
  const { s, c } = await owned();
  rig.fake.setKnobs({ navFail: "net::ERR at https://user:hunter2@example.com/x while reading /Users/bip/.secret/profile" });
  c.send({ type: "bnav", id: s.id, action: "reload" });
  const [r] = await c.wait("bnavres");
  expect(r!.error).toContain("https://example.com/x");
  expect(JSON.stringify(r)).not.toMatch(/hunter2|\/Users\/bip/);
});

test("a goto whose normalized URL is over the limit is refused", async () => {
  const { s, c } = await owned();
  c.send({ type: "bnav", id: s.id, action: "goto", url: `${site.url}/a${" b".repeat(700)}` }); // 1400 characters become 2800 once the spaces are %20
  expect((await c.wait("bnavres"))[0]).toMatchObject({ ok: false, error: expect.stringContaining("over 2048") });
});

test("a read-only dashboard and a paired device without rights are refused", async () => {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller("abcdef123456"), rig.deps);
  const ro = await client(start({ readOnly: true, hub: { browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } } }), {}, null);
  ro.send({ type: "bnav", id: s.id, action: "reload" });
  expect((await ro.wait("bnavres"))[0]).toMatchObject({ ok: false, error: expect.stringMatching(/read-only/) });
  const port = start({ lan: true, hub: { browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } } });
  const dev = await phone(port);
  const paired = await client(port, { cookie: dev.cookie });
  paired.send({ type: "bnav", id: s.id, action: "reload" });
  expect((await paired.wait("bnavres"))[0]).toMatchObject({ ok: false, error: expect.stringMatching(/paired devices/) });
  expect(navCalls("reload")).toBe(0);
});

test("a throw inside the handler answers ok:false instead of an unhandled rejection", async () => {
  const sent: Frame[] = [];
  const nav = createNav({ send: (_ws, f) => void sent.push(f as Frame), run: () => rig.deps.run, gate: () => { throw new Error("registry unreadable"); }, setLoading: () => {} });
  await nav({} as TermWs, { id: "b-abcdef12-1", action: "reload" });
  expect(sent).toEqual([{ type: "bnavres", id: "b-abcdef12-1", ok: false, error: "navigation of b-abcdef12-1 failed" }]);
});

test("a hung CLI call is killed by the runner timeout and the session is free again", async () => {
  const { bin } = slowBinary(30); // test-only: sleeps far longer than any timeout here
  const sent: Frame[] = [];
  const nav = createNav({ send: (_ws, f) => void sent.push(f as Frame), run: () => realRunner(async () => bin, 200), gate: () => null, setLoading: () => {}, timeoutMs: 10_000 });
  // The runner spawns only for a session on file (1a2a4e88), so there has to be one.
  const { id } = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller("abcdef123456"), rig.deps);
  await nav({} as TermWs, { id, action: "reload" });
  expect(sent[0]).toMatchObject({ ok: false, error: expect.stringContaining("timed out") });
  const second = nav({} as TermWs, { id, action: "back" });
  await second;
  expect(sent[1]).toMatchObject({ ok: false, error: expect.stringContaining("timed out") }); // ran, was not refused as busy
});

test("a right-button mouse event passes through unchanged", () => {
  const ev = { type: "input_mouse", eventType: "mousePressed", x: 4, y: 9, button: "right", clickCount: 1, modifiers: 0 };
  expect(toUpstream(ev)).toEqual([{ ...ev, deltaX: undefined, deltaY: undefined }]);
});

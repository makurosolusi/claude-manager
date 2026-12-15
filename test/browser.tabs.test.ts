import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Runner } from "../src/browser/browser.runner.ts";
import { cdpUrlOf, followPopup, tabAction } from "../src/server/browser.tabs.ts";
import { FAKE_CDP_URL } from "./browser/fake.ab.ts";
import { type FakeAb, writeFakeAb } from "./browser/fake.ab.helper.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { writeJsonAtomic } from "./browser/fake.ab.daemon.ts";

// Tab control over the fake agent-browser: popup follow (targetId -> tN -> switch), tab actions, the CDP address check.

const ID = "b-tabs-1";
let fake: FakeAb;
let site: PageServer;
let run: Runner;
beforeEach(async () => {
  fake = writeFakeAb();
  site = await startPage();
  run = (argv) => fake.run(argv);
  await fake.run(["--session", ID, "open", site.url]);
});
afterEach(async () => {
  await fake.run(["--session", ID, "close"]);
  fake.stopAll();
  await site.stop();
});

const tabs = async () => (JSON.parse((await fake.run(["--session", ID, "tab", "list", "--json"])).out) as { data: { tabs: { tabId: string; active: boolean }[] } }).data.tabs;
const activeId = async () => (await tabs()).find((t) => t.active)?.tabId;
const tabCalls = () => fake.calls().filter((c) => c.argv.includes("tab") && !c.argv.includes("list")).map((c) => c.argv.slice(c.argv.indexOf("tab") + 1).join(" "));

test("followPopup maps the target id to its tab and switches to it", async () => {
  expect((await tabAction(run, ID, "new")).ok).toBe(true); // t2 opens and is active
  await fake.run(["--session", ID, "tab", "t1"]);
  expect(await activeId()).toBe("t1");
  expect(await followPopup(run, ID, "FAKE2")).toBe("t2");
  expect(await activeId()).toBe("t2");
});

test("followPopup gives null for a target that is not listed, without switching", async () => {
  expect(await followPopup(run, ID, "NOPE")).toBeNull();
  expect(tabCalls()).toEqual([]);
});

test("tabAction switch, new and close reach agent-browser with the right arguments", async () => {
  expect(await tabAction(run, ID, "new")).toEqual({ ok: true });
  expect(await tabAction(run, ID, "switch", "t1")).toEqual({ ok: true });
  expect(await activeId()).toBe("t1");
  expect(await tabAction(run, ID, "close", "t2")).toEqual({ ok: true });
  expect((await tabs()).map((t) => t.tabId)).toEqual(["t1"]);
  expect(tabCalls()).toEqual(["new", "t1", "close t2"]);
});

test("tabAction refuses a tab id that is not tN before any call", async () => {
  for (const bad of ["t", "2", "T1", "t1 ", "--json", "t1;x", "FAKE1", ""]) {
    const r = await tabAction(run, ID, "switch", bad);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("t1");
  }
  expect((await tabAction(run, ID, "close", "../x")).ok).toBe(false);
  expect((await tabAction(run, ID, "switch")).ok).toBe(false);
  expect(tabCalls()).toEqual([]);
});

test("tabAction reports an unknown tab as an error, never throws", async () => {
  const r = await tabAction(run, ID, "switch", "t9");
  expect(r.ok).toBe(false);
  expect(r.error).toContain("t9");
  const dead: Runner = async () => { throw new Error("spawn /secret/path failed"); };
  const d = await tabAction(dead, ID, "new");
  expect(d.ok).toBe(false);
  expect(d.error).not.toContain("secret");
});

test("cdpUrlOf returns the loopback address and refuses anything else", async () => {
  expect(await cdpUrlOf(run, ID)).toBe(FAKE_CDP_URL);
  for (const bad of ["ws://example.com:9222/devtools/browser/X", "wss://127.0.0.1:9/devtools/browser/X", "http://127.0.0.1:9/", "ws://127.0.0.1.evil.com:9/x", "ws://user@127.0.0.1:9/x", ""]) {
    writeJsonAtomic(join(fake.dir, "sessions", `${ID}.cdpurl.json`), bad);
    const err = await cdpUrlOf(run, ID).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("example.com");
  }
  writeJsonAtomic(join(fake.dir, "sessions", `${ID}.cdpurl.json`), "ws://localhost:9222/devtools/browser/abc-1");
  expect(await cdpUrlOf(run, ID)).toBe("ws://localhost:9222/devtools/browser/abc-1");
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pinnedAgentBrowser } from "../src/browser/browser.install.ts";
import { OBSERVE_MAX_CHARS, renderObserved, withObserve } from "../src/browser/browser.observe.ts";
import { agentBrowserPath, shotsDir } from "../src/browser/browser.paths.ts";
import { AGENT_BROWSER_PIN } from "../src/browser/browser.pin.ts";
import { reap, SWEEP_EVERY_MS } from "../src/browser/browser.reap.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// Speed of a verb: how many agent-browser processes it starts (each costs a spawn), and what it prints after the page changed.

let rig: Rig;
let site: PageServer;
let said: string[];
let errs: string[];
beforeEach(async () => {
  rig = makeRig();
  site = await start();
  [said, errs] = [[], []];
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const io = (env?: Record<string, string>): BrowserIo => ({ deps: rig.deps, caller: caller(), out: (t) => void said.push(t), err: (t) => void errs.push(t), ...(env && { env }) });
const run = (args: string[], env?: Record<string, string>) => runBrowser(args, io(env));
/** The agent-browser calls one command made, as the verb word of each (the fake records every process it is started as). */
async function calls(args: string[], env?: Record<string, string>): Promise<string[][]> {
  const before = rig.fake.calls().length;
  expect(await run(args, env)).toBe(0);
  return rig.fake.calls().slice(before).map((c) => c.argv);
}

describe("processes per verb", () => {
  const budget: [string[], number][] = [
    [["snapshot"], 1],
    [["get", "title"], 1],
    [["shot"], 1],
    [["click", "@e2"], 3], // the element probe (T-857 cursor and yes-gate), the click, then one batch for url and title
    [["fill", "@e4", "alice"], 3], // the element probe (it also reads the field type), the fill batch, url and title
  ];
  test("open stays within 4: launch, stream off, thumbnail, title", async () => {
    const made = await calls(["open", `${site.url}/login`]);
    expect(made.length, JSON.stringify(made)).toBeLessThanOrEqual(4);
    expect(made.some((a) => a.includes("--version"))).toBe(false);
  });
  for (const [args, max] of budget) {
    test(`${args[0]} stays within ${max}`, async () => {
      await run(["open", `${site.url}/login`]);
      const made = await calls(args);
      expect(made.length, JSON.stringify(made)).toBeLessThanOrEqual(max);
      expect(made.some((a) => a.includes("--version"))).toBe(false);
    });
  }

  test("the page line comes from one batched get url + get title", async () => {
    await run(["open", `${site.url}/login`]);
    const made = await calls(["click", "@e2"]);
    expect(made.filter((a) => a.includes("batch"))).toHaveLength(2); // the T-857 element probe, then url + title
    expect(made.some((a) => a.includes("get"))).toBe(false);
  });

  test("the runner looks up the pinned binary without running it", async () => {
    const file = agentBrowserPath(AGENT_BROWSER_PIN.version);
    const ran = join(dirname(file), "ran");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\necho x >> ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    expect(await pinnedAgentBrowser()).toBe(file);
    expect(existsSync(ran)).toBe(false);
  });
});

describe("what a page-changing verb prints", () => {
  test("click prints the first line, the page line and the change; a repeat says nothing changed", async () => {
    await run(["open", `${site.url}/login`]);
    said.length = 0;
    await run(["click", "@e2"]);
    const lines = said.join("\n").split("\n");
    expect(lines[0]).toBe("✓ Done");
    expect(lines[1]).toBe(`page: 127.0.0.1:${site.port}/login "test page"`);
    expect(lines.some((l) => l.startsWith("observation"))).toBe(false);
    expect(lines.length).toBeGreaterThan(2);
    said.length = 0;
    await run(["click", "@e2"]);
    expect(said.join("\n")).toContain("no change after click @e2. Next: claude-manager browser snapshot -i");
  });

  test("the observation is passed with --observe, before any -- and not under --json", () => {
    expect(withObserve(["click", "@e1"], "click", 0)).toEqual(["click", "@e1", "--observe"]);
    expect(withObserve(["fill", "@e1", "--", "a", "b"], "fill", 0)).toEqual(["fill", "@e1", "--observe", "--", "a", "b"]);
    expect(withObserve(["--json", "click", "@e1"], "click", 1)).toEqual(["--json", "click", "@e1"]);
    expect(withObserve(["snapshot"], "snapshot", 0)).toEqual(["snapshot"]);
    expect(withObserve(["click", "@e1", "--observe"], "click", 0)).toEqual(["click", "@e1", "--observe"]);
  });

  test("a wait that matched prints what matched and the page line, not the stale-refs note", () => {
    const out = renderObserved("✓ Text found: Saved\nobservation r3 unchanged", "page: x/y", "wait");
    expect(out).toBe("✓ Text found: Saved\npage: x/y");
    expect(renderObserved("✓ Done\nobservation r3 unchanged", "page: x/y", "click @e1")).toContain("no change after click @e1");
  });

  test("a long observation is cut at a line end to the cap and says how to read the rest", () => {
    const tree = Array.from({ length: 400 }, (_, i) => `- button "Item ${i}" [ref=e${i}]`).join("\n");
    const out = renderObserved(`✓ Done\nobservation r2 full\n${tree}`, "page: x/y", "click @e1");
    const [head, page, ...body] = out.split("\n");
    expect([head, page]).toEqual(["✓ Done", "page: x/y"]);
    const shown = body.slice(0, -1).join("\n");
    expect(shown.length).toBeLessThanOrEqual(OBSERVE_MAX_CHARS);
    expect(shown.endsWith("]")).toBe(true);
    expect(body.at(-1)).toMatch(/^… \d+ chars cut; narrow it with `claude-manager browser snapshot -i -s "#main"`$/);
  });

  test("a typed secret is masked in everything printed, observation included", async () => {
    await run(["open", `${site.url}/login`]);
    said.length = 0;
    await run(["fill", "@e4", "--secret-env", "PW"], { PW: "hunter2-secret" });
    const all = [...said, ...errs].join("\n");
    expect(all).toContain("page: ");
    expect(all).toContain("textbox [ref=e4]: ***");
    expect(all).not.toContain("hunter2");
  });
});

describe("reap sweeps", () => {
  const oldShot = () => {
    const f = join(shotsDir(), "old.png");
    mkdirSync(shotsDir(), { recursive: true });
    writeFileSync(f, "x");
    const t = new Date(Date.now() - 30 * 24 * 3_600_000);
    utimesSync(f, t, t);
    return f;
  };

  test("throttled, the file sweeps run once a minute; unthrottled, every time", async () => {
    const f = oldShot();
    expect((await reap(rig.deps, { throttleSweeps: true })).shots).toBe(1);
    expect(existsSync(f)).toBe(false);
    const g = oldShot();
    expect((await reap(rig.deps, { throttleSweeps: true })).shots).toBe(0);
    expect(existsSync(g)).toBe(true);
    expect((await reap(rig.deps)).shots).toBe(1);
    oldShot();
    const later = { ...rig.deps, now: () => Date.now() + SWEEP_EVERY_MS + 1 };
    expect((await reap(later, { throttleSweeps: true })).shots).toBe(1);
    expect(readFileSync(join(dirname(shotsDir()), ".sweep"), "utf8")).toMatch(/^\d+$/);
  });
});

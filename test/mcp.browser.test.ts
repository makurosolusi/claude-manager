import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { SLOW_STEPS } from "../src/browser/browser.page.ts";
import { claimSession, readSession, removeSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { CliError } from "../src/cli.error.ts";
import { runSlowScroll } from "../src/commands/browser.command.scroll.ts";
import { browserPageTool, refByText } from "../src/mcp/mcp.browser.ts";
import { caller } from "./browser/session.deps";

const rec = (over: Partial<StoredSession> = {}): StoredSession => ({
  id: "x", owner: { callerId: "m1", agent: "manager", task: "" }, profile: "p", clone: null, streamPort: null, daemonPid: null,
  createdAt: 1, lastBeat: 1, lastAction: "open", url: "a.test/", control: "agent", attention: null, headed: false, ...over,
});

/** A fake agent-browser: a page with a scroll position, a URL Enter changes, a probe name and the attributes of a field. */
function fakePage(o: { probeName?: string; field?: Record<string, string> } = {}) {
  const calls: string[][] = [];
  let y = 0;
  let url = "http://a.test/";
  let now = 1_000_000;
  const json = (v: unknown) => ({ code: 0, out: JSON.stringify(v), err: "" });
  const deps = {
    now: () => (now += 10),
    run: async (argv: string[], stdin?: string) => {
      calls.push(argv);
      const verbAt = argv.findIndex((a, i) => i > 1 && !a.startsWith("-"));
      const verb = argv[verbAt];
      if (verb === "eval") return json({ success: true, data: { result: argv[verbAt + 1] === "window.innerHeight" ? 600 : y } });
      // The element probe (box, text, aria-label, type, value, url) asks for the url too, so it is matched first.
      if (verb === "batch" && stdin?.includes('"box"')) return json([{ x: 1, y: 2, width: 3, height: 4 }, { text: o.probeName ?? "Next" }, { value: "" }, { value: "" }, { value: "" }, { url }].map((result) => ({ success: true, result })));
      if (verb === "batch" && stdin?.includes('"url"')) return json([{ result: { url } }, { result: { title: "T" } }]);
      if (verb === "batch" && stdin?.includes('"autocomplete"')) return json(["type", "autocomplete", "name", "aria-label", "placeholder"].map((a) => ({ success: true, result: { value: o.field?.[a] ?? "" } })));
      if (verb === "scroll") y += Number(argv[verbAt + 2]);
      if (verb === "press" && argv[verbAt + 1] === "Enter") url = "http://a.test/result";
      if (verb === "snapshot") return { code: 0, out: '- textbox "Search" [ref=e1]\n- button "Sign in" [ref=e2]', err: "" };
      return { code: 0, out: "✓ Done", err: "" };
    },
  } as unknown as BrowserDeps;
  return { deps, calls, verbs: () => calls.map((c) => c.filter((a) => !a.startsWith("-") && !a.startsWith("b-"))[0]) };
}

const textOf = (r: { content: { text: string }[] }) => r.content[0]!.text;

describe("browser_page", () => {
  let home: string;
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.CLAUDE_MANAGER_HOME;
    home = mkdtempSync(join(tmpdir(), "bpage-"));
    process.env.CLAUDE_MANAGER_HOME = home;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });

  const setup = (over: Partial<StoredSession> = {}, page = fakePage(), key = "m1") => {
    const id = claimSession(key, (i) => rec({ ...over, id: i })).id;
    const waits: number[] = [];
    const tool = browserPageTool({ managerId: "m1", call: async () => ({}) }, { deps: () => page.deps, wait: async (ms) => void waits.push(ms) });
    return { id, tool, page, waits };
  };

  test("refuses a session the caller does not hold: another agent's, or one the owner took over", async () => {
    const other = setup({ owner: { callerId: "someone-else", agent: "x", task: "" } }, fakePage(), "someone-else");
    const r = await other.tool.handler({ op: "scroll", session: other.id });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("belongs to another session");
    expect(other.page.verbs()).not.toContain("scroll");

    const held = setup({ control: "owner" });
    const h = await held.tool.handler({ op: "scroll", session: held.id, dir: "down" });
    expect(h.isError).toBe(true);
    expect(textOf(h)).toStartWith("the owner holds this browser now");
    expect(held.page.verbs()).not.toContain("scroll");
    expect((await held.tool.handler({ op: "look", session: held.id })).isError).toBeUndefined(); // look still works
  });

  test("with two browsers of its own and no session it names both and takes neither them nor the owner's", async () => {
    const { id, tool, page } = setup();
    const second = claimSession("m1", (i) => rec({ id: i, createdAt: 2 })).id;
    claimSession("owner", (i) => rec({ id: i, owner: { callerId: null, agent: "owner", task: "" }, startedBy: "owner", attached: null }));
    const r = await tool.handler({ op: "look" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(`Several browsers are open here, some may be another helper's: ${second} (a.test/), ${id} (a.test/). Pass session.`);
    expect(page.calls).toEqual([]);
  });

  test("a slow scroll runs several steps, each a full verb, and reports scrollY before and after", async () => {
    const { id, tool, page, waits } = setup();
    const r = await tool.handler({ op: "scroll", session: id, dir: "down", amount: "page", slow: true });
    const body = JSON.parse(textOf(r));
    expect(body).toMatchObject({ ok: true, steps: SLOW_STEPS, px: 600, moved: true, scrollY: { before: 0, after: 600 } });
    expect(body.trail).toEqual([100, 200, 300, 400, 500, 600]);
    expect(page.calls.filter((c) => c.includes("scroll"))).toHaveLength(SLOW_STEPS);
    expect(waits).toHaveLength(SLOW_STEPS - 1);
    expect(readSession(id)?.loop ?? null).toBeNull(); // moving steps never count as a loop
  });

  test("key Enter is passed to agent-browser as press Enter, and the URL change is reported", async () => {
    const { id, tool, page } = setup();
    const body = JSON.parse(textOf(await tool.handler({ op: "key", session: id, key: "Enter" })));
    expect(page.calls.some((c) => c.slice(0, 4).join(" ") === `--session ${id} press Enter`)).toBe(true);
    expect(body.url).toEqual({ before: "a.test", after: "a.test/result" });
    expect((await tool.handler({ op: "key", session: id, key: "F5" })).isError).toBe(true);
  });

  test("type with submit types through the stdin batch, then presses Enter", async () => {
    const { id, tool, page } = setup();
    const body = JSON.parse(textOf(await tool.handler({ op: "type", session: id, ref: "e1", text: "kucing", submit: true })));
    expect(body).toMatchObject({ ok: true, target: "@e1", submitted: true, url: { after: "a.test/result" } });
    expect(page.calls.some((c) => c.includes("kucing"))).toBe(false); // the text never rides on argv
  });

  test("password and secret fields are refused before anything is typed", async () => {
    const fields: Record<string, string>[] = [{ type: "password" }, { autocomplete: "one-time-code" }, { "aria-label": "API key" },
      { "aria-label": "Kata sandi" }, { name: "kata_sandi" }, { placeholder: "Kunci API" }, { "aria-label": "Kode verifikasi" }, { placeholder: "Nomor kartu" }];
    for (const field of fields) {
      const { id, tool, page } = setup({}, fakePage({ field }));
      const r = await tool.handler({ op: "type", session: id, text: "hunter2" });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toStartWith("refused: that is a password or secret field");
      expect(page.verbs()).not.toContain("type");
      removeSession(id);
    }
  });

  test("the yes-gate holds a risky click and says so", async () => {
    const { id, tool, page } = setup({}, fakePage({ probeName: "Sign in" }));
    const r = await tool.handler({ op: "click", session: id, text: "sign in" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toStartWith(`held: waiting for the owner's yes to click "Sign in"`);
    expect(page.verbs()).not.toContain("click");
    // The yes is bound to the page's site, the action, the element and the name the owner is shown.
    expect(readSession(id)?.gate).toMatchObject({ key: JSON.stringify(["a.test", "click", "@e2", "Sign in"]), answer: null });
  });

  test("a closed session gives a clear error, never ok", async () => {
    const { id, tool } = setup();
    removeSession(id);
    const r = await tool.handler({ op: "scroll", session: id });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(`session closed: ${id} is no longer open.`);
  });

  test("refByText: exact name first, else one containing it; none or many is an error", () => {
    const snap = '- button "Sign in" [ref=e2]\n- link "Sign in help" [ref=e5]\n- link "Docs" [ref=e7]';
    expect(refByText(snap, "sign in")).toEqual({ ref: "@e2" });
    expect(refByText(snap, "docs")).toEqual({ ref: "@e7" });
    expect(refByText(snap, "Pricing")).toMatchObject({ error: expect.stringContaining("no such element") });
    expect(refByText(snap, "sign")).toMatchObject({ error: expect.stringContaining('2 elements match "sign": e2 "Sign in", e5 "Sign in help"') });
  });

  test("CLI: browser scroll --slow takes the same steps and prints scrollY per step", async () => {
    const page = fakePage();
    const id = claimSession("abcdef123456", (i) => rec({ id: i, owner: { callerId: "abcdef123456", agent: "m", task: "" } })).id;
    const out: string[] = [];
    const usage = (p: string) => new CliError(p);
    const code = await runSlowScroll(["down", "300", "--slow", "--session", id], { deps: page.deps, caller: caller(), out: (t) => void out.push(t), err: (t) => void out.push(t), sleep: async () => {} }, usage);
    expect({ code, out }).toMatchObject({ code: 0 });
    expect(out.join("\n")).toBe(`scrolled down 300px in ${SLOW_STEPS} steps: scrollY 0 -> 50 -> 100 -> 150 -> 200 -> 250 -> 300`);
  });
});

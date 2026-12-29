import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type DesktopIo, runDesktop } from "../src/commands/desktop.command.ts";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { OLD_DASHBOARD, OLD_HELPER, withNeeds } from "../src/desktop/desktop.controls.ts";
import { badSteps, BEHIND_ONLY } from "../src/desktop/desktop.gate.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import type { ActResult, AgentCall, RunView, Step } from "../src/desktop/desktop.types.ts";
import { refusalText } from "../src/desktop/desktop.words.ts";
import { A, makeRig, node, see, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...args: unknown[]) => void logged.push(args.join(" "));
});
afterEach(() => Object.assign(console, saved));

const parse = (text: string, behind?: string, snap?: string) => parseSteps(text, { behind, snap, readSvg: () => "" });
function steps(text: string, behind?: string, snap?: string): Step[] {
  const got = parse(text, behind, snap);
  if (!got.ok) throw new Error(got.error);
  return got.steps;
}

/** A helper whose `read` answers `of`, from `from` on, at most 20,000 at a time. */
function mac(of: string = "") {
  const r = makeRig();
  r.rig.on = {
    hello: () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 }),
    read: ({ from }) => {
      const rest = of.slice((from as number | undefined) ?? 0);
      return { text: rest.slice(0, 20_000), ...(rest.length > 20_000 ? { more: rest.length - 20_000 } : {}) };
    },
  };
  return r;
}
type Rig = ReturnType<typeof mac>;

async function work(r: Rig, list: Step[], more: { snap?: string; behind?: string } = {}): Promise<RunView> {
  const going = r.broker.agent({ agent: A, do: "run", steps: withNeeds(list), ...more });
  await r.rig.advance(12_000);
  const got = await going;
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const reason = (v: RunView) => (v.stop ? why(v.stop.why) : "ok");
const reads = (r: Rig) => r.rig.calls.filter((c) => c.m === "read").map((c) => c.fields);

/** The command with a dashboard that answers these, one after the other. */
async function cli(args: string[], ...replies: ActResult[]) {
  const sent: AgentCall[] = [], out: string[] = [], err: string[] = [];
  const io: DesktopIo = {
    api: () => async (_method, _path, body) => (sent.push(body as AgentCall), { status: 200, body: replies[Math.min(sent.length, replies.length) - 1]! }),
    caller: { agent: true, id: "abcdef123456", by: "manager:abcdef123456" }, out: (s) => out.push(s), err: (s) => err.push(s),
    sleep: async () => {}, now: () => 0, stdin: async () => "", readSvg: () => "",
  };
  return { code: await runDesktop(args, io), sent, out: out.join("\n"), err };
}
const printed = (run: RunView) => cli(["do", "read"], { ok: true, run });

describe("the line and the request", () => {
  test("7: behind, a window and a place are carried, and no act or question", async () => {
    const r = mac("hi");
    expect(steps(`read "Notes" --from 20000 in "Letter"`)[0]).toMatchObject({ do: "read", at: { name: "Notes" }, from: 20_000, place: { at: "window", title: "Letter" } });
    expect(steps("read in menubar")[0]).toMatchObject({ do: "read", place: { at: "menubar" } });
    expect(steps("read")[0]).not.toHaveProperty("at");

    await work(r, steps("read", "Mail"), { behind: "Mail" });
    expect(reads(r)).toEqual([{ behind: { pid: 1, windowId: 1 } }]);

    r.rig.on.place = () => ({ on: { at: "window", pid: 1, windowId: 2 }, front: { ...r.rig.front, windowId: 2 } });
    await work(r, steps(`read "Notes" in "Letter"`));
    expect(r.rig.last("place")).toMatchObject({ place: { at: "window", title: "Letter" } });
    expect(reads(r).at(-1)).toEqual({ named: { name: "Notes" } });

    r.rig.on.place = () => ({ on: { at: "menubar", pid: 3, windowId: 4 }, front: r.rig.front });
    await work(r, steps("read in menubar"));
    expect(reads(r).at(-1)).toEqual({ on: { at: "menubar", pid: 3, windowId: 4 } });
    expect([r.rig.count("probe"), r.rig.count("act"), r.broker.view().ask]).toEqual([0, 0, null]);
    expect(badSteps(withNeeds(steps("read in menubar")), undefined, "Mail")).toMatchObject({ what: BEHIND_ONLY });
  });

  test("7: an element number goes with its look", async () => {
    const r = mac("x");
    const snap = await see(r);
    expect(reason(await work(r, steps("read 2 --from 0", undefined, snap), { snap }))).toBe("ok");
    expect(reads(r)).toEqual([{ at: { ref: 2 }, snap, from: 0 }]);
  });

  test.each([`read --from -1`, `read --from x`, `read --from`, `read "a" "b"`, `read --from 10000001`, `read 3,4`, `read --from 1.5`])("5: %s is refused before anything is sent", async (line) => {
    expect(parse(line, undefined, "s")).toMatchObject({ ok: false, line: 1 });
    const got = await cli(["do", line, "--snap", "s"], { ok: true });
    expect([got.code, got.sent]).toEqual([1, []]);
  });

  test("5: the server checks the same, and --from stays a word elsewhere", () => {
    const bad = (step: Record<string, unknown>) => badSteps([{ line: 1, text: "", do: "read", ...step }], "s");
    for (const step of [{ from: -1 }, { from: 1.5 }, { from: "1" }, { from: 10_000_001 }, { at: { px: [1, 2] } }, { at: {} }]) expect([step, bad(step)]).toEqual([step, expect.anything()]);
    expect([bad({ from: 10_000_000 }), bad({ at: { ref: 1 } })]).toEqual([null, null]);
    expect(steps("type --from")[0]).toMatchObject({ act: { text: "--from" } });
  });

  test("12: an older helper or dashboard is told as that", async () => {
    const list = withNeeds(steps("read"));
    expect(list[0]).toMatchObject({ do: "needs", v: 2 });
    const r = makeRig();
    expect(await r.broker.agent({ agent: A, do: "run", steps: list })).toMatchObject({ refused: "helper", message: OLD_HELPER });
    expect(r.rig.count("read")).toBe(0);
    expect((await cli(["do", "read"], { ok: false, refused: "bad-input", message: "Line 1: Unknown step." })).err).toEqual([OLD_DASHBOARD]);
  });
});

describe("what comes back", () => {
  test("1: a short text stands under its line", async () => {
    const run = await work(mac("a".repeat(300)), steps("read"));
    expect(run.done).toEqual([{ line: 1, text: "a".repeat(300) }]);
    expect((await printed(run)).out).toContain(`Text of line 1 (300 characters):\n${"a".repeat(300)}`);
  });

  test("2: a long one is given in two parts, the hint with the same name and place", async () => {
    const long = "b".repeat(34_000);
    const r = mac(long);
    const first = await work(r, steps("read"));
    expect(first.done[0]).toMatchObject({ more: 14_000 });
    expect((await printed(first)).out).toContain("Text of line 1 (20,000 characters):");
    expect((await printed(first)).out).toContain("b\n… 14,000 more: read --from 20000\n");
    const rest = await work(r, steps(`read "Notes" --from 20000`));
    expect(rest.done).toEqual([{ line: 1, text: "b".repeat(14_000) }]);
    expect((await printed(rest)).out).not.toContain("more:");

    r.rig.on.place = () => ({ on: { at: "window", pid: 1, windowId: 2 }, front: { ...r.rig.front, windowId: 2 } });
    const named = await work(r, steps(`read field "No\\"tes…" #2 in "Letter…"`));
    const again = named.done[0]!.again!;
    expect(again).toBe(`read field "No\\"tes…" #2 --from 20000 in "Letter…"`);
    expect(steps(again)[0]).toMatchObject({ at: { name: 'No"tes', starts: true, kind: "field", nth: 2 }, from: 20_000, place: { title: "Letter", starts: true } });
  });

  test("3: an empty text is said, and nothing follows", async () => {
    const run = await work(mac(""), steps("read"));
    expect(run.done).toEqual([{ line: 1, text: "" }]);
    expect((await printed(run)).out.split("\n")[1]).toBe("Text of line 1 (0 characters).");
  });

  test("4: between two clicks the list goes on", async () => {
    const run = await work(mac("middle"), steps(`click "A"\nread\nclick "B"`));
    expect([reason(run), run.done.map((d) => [d.line, d.text])]).toEqual(["ok", [[1, undefined], [2, "middle"], [3, undefined]]]);
    expect((await printed(run)).out).toContain("Text of line 2 (6 characters):\nmiddle");
  });

  test("8: the fourth read of a full one is refused, the first three are in the answer", async () => {
    const r = mac("c".repeat(30_000));
    const run = await work(r, steps("read\nread\nread\nread"));
    expect(run.done.map((d) => d.text!.length)).toEqual([20_000, 20_000, 20_000]);
    expect(run.stop).toMatchObject({ line: 4, why: { message: "A list reads at most 60,000 characters. Start another list." } });
    expect(reads(r).length).toBe(3);
    expect((await printed(run)).out).toContain("Text of line 3 (20,000 characters):");
  });

  test("8: a read that would pass the limit is cut at it", async () => {
    const r = mac();
    const sizes = [15_000, 20_000, 20_000, 9_000];
    r.rig.on.read = () => ({ text: "d".repeat(sizes.shift()!) });
    const run = await work(r, steps("read\nread\nread\nread"));
    expect(run.done.map((d) => [d.text!.length, d.more])).toEqual([[15_000, undefined], [20_000, undefined], [20_000, undefined], [5_000, 4_000]]);
  });

  test("9: more than 20,000 from the helper is cut, and counted", async () => {
    const r = mac();
    r.rig.on.read = () => ({ text: "e".repeat(25_000), more: 1_000 });
    expect((await work(r, steps("read"))).done[0]).toMatchObject({ text: "e".repeat(20_000), more: 6_000, again: "read --from 20000" });
    r.rig.on.read = () => ({ text: `${"e".repeat(19_999)}😀` });
    expect((await work(r, steps("read"))).done[0]).toMatchObject({ text: "e".repeat(19_999), more: 2 });
    r.rig.on.read = () => ({ nothing: true });
    expect(reason(await work(r, steps("read")))).toBe("helper");
  });

  test("11: lines and tabs stay, cursor and colour codes go, in print and in --json", async () => {
    const run = await work(mac("a\tb\r\nc\n\x1b[31mred\x1b[0m\x07\x1b]0;t\u009b2J\b"), steps("read"));
    const clean = "a\tb\nc\nred]0;t2J";
    expect(run.done[0]!.text).toBe(clean);
    expect((await printed(run)).out).toContain(clean);
    const json = (await cli(["do", "read", "--json"], { ok: true, run })).out;
    expect(JSON.parse(json.split("\n")[1]!).done).toEqual([{ line: 1, text: clean }]);
  });
});

describe("refused", () => {
  test("6: a password field and a never-program, with the usual sentences", async () => {
    const r = mac("secret");
    r.rig.on.see = () => ({ snap: { id: "s1", app: "Mail", bundleId: "com.apple.mail", windowId: 1, title: "Inbox", display: {}, nodes: [{ ...node(1), secure: true }] } });
    const snap = await see(r);
    const byNumber = await work(r, steps("read 1", undefined, snap), { snap });
    expect(byNumber.stop!.why).toMatchObject({ refused: "secure", message: expect.stringContaining(refusalText("secure")) });

    r.rig.on.read = () => Promise.reject(new HelperError("secure", "no", undefined, { answered: true }));
    expect(reason(await work(r, steps(`read "Password"`)))).toBe("secure");

    const n = mac("secret");
    n.rig.front = { ...n.rig.front, app: "SecurityAgent", bundleId: "com.apple.SecurityAgent" };
    expect((await work(n, steps("read"))).stop!.why).toMatchObject({ refused: "never", message: expect.stringContaining(refusalText("never")) });
    expect([reads(r).length, reads(n).length]).toEqual([1, 0]);
    expect(n.rig.audits.find((a) => a.verb === "read")).toMatchObject({ decision: "deny", note: "never" });
  });

  test("a protected program is read without a question", async () => {
    const r = mac("ls");
    r.rig.front = { ...r.rig.front, app: "Terminal", bundleId: "com.apple.Terminal" };
    expect((await work(r, steps("read"))).done[0]!.text).toBe("ls");
  });
});

describe("kept nowhere", () => {
  const MARK = "ZEBRAFISH";

  test("10: not in the audit, the status, the note, the page, a log, nor after it was given out", async () => {
    const r = mac(`${MARK} `.repeat(3_000));
    const run = await work(r, steps("read"));
    expect(run.done[0]!.text).toContain(MARK);
    const later = await r.broker.agent({ agent: A, do: "more", run: run.id, after: 0 });
    r.rig.on.read = () => Promise.reject(new HelperError("helper", `broke at ${MARK}`));
    await work(r, steps("read"));
    expect(JSON.stringify([r.rig.audits, r.broker.view(), r.rig.note, logged, later])).not.toContain(MARK);
    expect(r.rig.audits.find((a) => a.verb === "read")).toEqual({ verb: "read", decision: "allow", agent: A, app: "Mail" });
  });

  test("a text nobody comes for is dropped", async () => {
    const r = mac(MARK);
    let answer = (_: { text: string }) => {};
    r.rig.on.read = () => new Promise((resolve) => (answer = resolve));
    const going = r.broker.agent({ agent: A, do: "run", steps: withNeeds(steps("read")) });
    await r.rig.advance(10_000, 500);
    const got = await going;
    if (!got.ok || !got.run) throw new Error("no list");
    answer({ text: MARK });
    await r.rig.advance(5_000);
    const late = await r.broker.agent({ agent: A, do: "more", run: got.run.id, after: 0 });
    expect(late).toMatchObject({ ok: true, run: { more: false, done: [{ line: 1 }] } });
    expect(JSON.stringify(late)).not.toContain(MARK);
  });
});

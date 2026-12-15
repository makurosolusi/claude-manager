import { expect, test } from "bun:test";
import type { RunResult, Runner } from "../src/browser/browser.runner.ts";
import { AGENT_VIEWPORT, COPY_MAX_CHARS, COPY_SCRIPT, DIALOG_TEXT_MAX_CHARS, createOps, type OpsHooks } from "../src/server/browser.ops.ts";
import type { TermWs } from "../src/server/managers.term.ts";

// The wave 3 page ops over a stubbed agent-browser: copy (eval --json shape, cap), dialog answers, and the resize
// debounce, clamp, owner-only rule and the restore on hand-back.

type Frame = Record<string, unknown>;
const ID = "b-abcdef12-1"; // test-only
const DEBOUNCE = 30; // test-only: short debounce

/** A runner that records argv and answers from `answer` (default: ok, empty output). */
function rig(over: Partial<OpsHooks> = {}, answer: (argv: string[]) => Partial<RunResult> = () => ({})) {
  const calls: string[][] = [];
  const stdins: (string | undefined)[] = [];
  const sent: { ws: TermWs; f: Frame }[] = [];
  let holds = true;
  const run: Runner = async (argv, stdin) => {
    calls.push(argv);
    stdins.push(stdin);
    return { code: 0, out: "", err: "", ...answer(argv) } as RunResult;
  };
  const ops = createOps({
    send: (ws, f) => void sent.push({ ws, f: f as Frame }),
    run: () => run,
    gate: () => null,
    tabAction: async () => ({ ok: true }),
    ownerHolds: () => holds,
    debounceMs: DEBOUNCE,
    ...over,
  });
  return { ops, calls, stdins, sent, frames: () => sent.map((s) => s.f), release: () => (holds = false) };
}
const ws = (n: string) => ({ data: { by: n } }) as unknown as TermWs;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(10);
  expect(ok()).toBe(true);
};
const evalOut =(result: unknown) => JSON.stringify({ success: true, data: { origin: "http://x/", result }, error: null });

test("copy evals the selection script and sends bclip then bopres ok to the sender", async () => {
  const r = rig({}, () => ({ out: evalOut("llo w") }));
  const me = ws("a");
  await r.ops.copy(me, ID);
  expect(r.calls).toEqual([["--session", ID, "eval", "--json", COPY_SCRIPT]]);
  expect(r.sent.every((s) => s.ws === me)).toBe(true);
  expect(r.frames()).toEqual([{ type: "bclip", id: ID, text: "llo w" }, { type: "bopres", id: ID, op: "copy", ok: true }]);
  expect(COPY_SCRIPT).toContain("selectionStart");
  expect(COPY_SCRIPT).toContain("getSelection()");
});

test("copy cuts the text at the cap, and a non-string or failed eval is ok:false with no bclip", async () => {
  const big = rig({}, () => ({ out: evalOut("x".repeat(COPY_MAX_CHARS + 50)) }));
  await big.ops.copy(ws("a"), ID);
  expect((big.frames()[0]!.text as string).length).toBe(COPY_MAX_CHARS);
  const num = rig({}, () => ({ out: evalOut(42) }));
  await num.ops.copy(ws("a"), ID);
  expect(num.frames()).toEqual([{ type: "bopres", id: ID, op: "copy", ok: false, error: "copy: the page gave no text" }]);
  const bad = rig({}, () => ({ code: 1, err: "A JavaScript confirm dialog is blocking the page at /Users/x/run.sock" }));
  await bad.ops.copy(ws("a"), ID);
  expect(bad.frames()).toEqual([{ type: "bopres", id: ID, op: "copy", ok: false, error: "A JavaScript confirm dialog is blocking the page at <path>" }]);
});

test("dialog accept, accept with text, and dismiss go as one batch item on stdin, never on argv", async () => {
  const answered: string[] = [];
  const r = rig({ answered: (id) => void answered.push(id) });
  const texts = ["Budi", "-x", "--help", "--session other"];
  await r.ops.dialog(ws("a"), { id: ID, accept: true });
  for (const text of texts) await r.ops.dialog(ws("a"), { id: ID, accept: true, text });
  await r.ops.dialog(ws("a"), { id: ID, accept: false });
  expect(r.calls).toEqual(Array(6).fill(["--session", ID, "batch", "--bail"]));
  expect(r.stdins.map((s) => JSON.parse(s!))).toEqual([[["dialog", "accept"]], ...texts.map((t) => [["dialog", "accept", t]]), [["dialog", "dismiss"]]]);
  expect(r.frames()).toEqual(Array(6).fill({ type: "bopres", id: ID, op: "dialog", ok: true }));
  expect(answered).toEqual(Array(6).fill(ID));
});

test("a failed dialog answer is ok:false and the dialog is not marked answered", async () => {
  const answered: string[] = [];
  const r = rig({ answered: (id) => void answered.push(id) }, () => ({ code: 1, out: "✗ CDP error (Page.handleJavaScriptDialog): No dialog is showing" }));
  await r.ops.dialog(ws("a"), { id: ID, accept: true, text: "x" });
  expect(r.frames()).toEqual([{ type: "bopres", id: ID, op: "dialog", ok: false, error: "✗ CDP error (Page.handleJavaScriptDialog): No dialog is showing" }]);
  expect(answered).toEqual([]);
});

test("a bad dialog answer is refused without a CLI call", async () => {
  const r = rig();
  for (const f of [{ accept: "yes" }, { accept: true, text: "x".repeat(DIALOG_TEXT_MAX_CHARS + 1) }, { accept: true, text: 7 }, { accept: false, text: "a" }]) await r.ops.dialog(ws("a"), { id: ID, ...f });
  expect(r.calls).toEqual([]);
  expect(r.frames().map((f) => f.ok)).toEqual([false, false, false, false]);
});

test("a refused gate answers each op with its error and runs nothing", async () => {
  const r = rig({ gate: () => ({ status: 409, error: "the agent has control; take over first" }) });
  await r.ops.copy(ws("a"), ID);
  await r.ops.dialog(ws("a"), { id: ID, accept: true });
  await r.ops.tab(ws("a"), { id: ID, action: "new" });
  r.ops.resize(ws("a"), { id: ID, w: 800, h: 600 });
  await Bun.sleep(DEBOUNCE * 3);
  expect(r.calls).toEqual([]);
  expect(r.frames().map((f) => [f.op, f.ok, f.error])).toEqual(["copy", "dialog", "tab", "resize"].map((op) => [op, false, "the agent has control; take over first"]));
});

test("resize is debounced to the last size, clamped, and answered to every socket that asked", async () => {
  const r = rig();
  const [a, b] = [ws("a"), ws("b")];
  r.ops.resize(a, { id: ID, w: 300, h: 200 });
  r.ops.resize(b, { id: ID, w: 2000.4, h: 1200 });
  r.ops.resize(a, { id: ID, w: 1000.6, h: 100 });
  expect(r.calls).toEqual([]);
  await Bun.sleep(DEBOUNCE * 3);
  await r.ops.settled();
  expect(r.calls).toEqual([["--session", ID, "set", "viewport", "1001", "300"]]);
  expect(r.sent.map((s) => s.ws)).toEqual([a, b]);
  expect(r.frames()).toEqual(Array(2).fill({ type: "bopres", id: ID, op: "resize", ok: true }));
});

test("resize clamps a too-small pane to the minimum and a too-big one to the launch size", async () => {
  const r = rig();
  r.ops.resize(ws("a"), { id: ID, w: 10, h: 10 });
  await Bun.sleep(DEBOUNCE * 3);
  r.ops.resize(ws("a"), { id: ID, w: 5000, h: 5000 });
  await Bun.sleep(DEBOUNCE * 3);
  await r.ops.settled();
  expect(r.calls.map((c) => c.slice(-2))).toEqual([["500", "300"], ["1440", "900"]]);
});

test("a resize is refused for a bad size and dropped when the owner let go before it fired", async () => {
  const r = rig();
  r.ops.resize(ws("a"), { id: ID, w: "wide", h: 600 });
  r.ops.resize(ws("a"), { id: ID, w: Number.NaN, h: 600 });
  expect(r.frames().map((f) => f.error)).toEqual(["w and h must be numbers", "w and h must be numbers"]);
  r.ops.resize(ws("a"), { id: ID, w: 800, h: 600 });
  r.release();
  await Bun.sleep(DEBOUNCE * 3);
  expect(r.calls).toEqual([]);
  expect(r.frames()[2]).toMatchObject({ op: "resize", ok: false, error: expect.stringContaining("no longer holds") });
});

test("hand-back restores the launch size only after the owner resized, and cancels a waiting resize", async () => {
  const r = rig();
  await r.ops.handBack(ID);
  expect(r.calls).toEqual([]); // never resized: nothing to undo
  r.ops.resize(ws("a"), { id: ID, w: 800, h: 600 });
  await Bun.sleep(DEBOUNCE * 3);
  await r.ops.settled();
  r.ops.resize(ws("a"), { id: ID, w: 900, h: 700 }); // still waiting at hand-back
  await r.ops.handBack(ID);
  await Bun.sleep(DEBOUNCE * 3);
  expect(r.calls.map((c) => c.slice(2))).toEqual([["set", "viewport", "800", "600"], ["set", "viewport", String(AGENT_VIEWPORT.w), String(AGENT_VIEWPORT.h)]]);
  expect(r.frames().at(-1)).toMatchObject({ op: "resize", ok: false, error: expect.stringContaining("handed back") });
  await r.ops.handBack(ID);
  expect(r.calls.length).toBe(2); // restored once
});

test("a hand-back while the first resize is still running restores after it, to the launch page size", async () => {
  let release!: () => void;
  const blocked = new Promise<void>((res) => (release = res));
  const calls: string[][] = [];
  const ops = createOps({
    send: () => {},
    run: () => async (argv) => {
      calls.push(argv.slice(2));
      if (calls.length === 1) await blocked;
      return { code: 0, out: "", err: "" };
    },
    gate: () => null,
    tabAction: async () => ({ ok: true }),
    ownerHolds: () => true,
    debounceMs: DEBOUNCE,
  });
  ops.resize(ws("a"), { id: ID, w: 800, h: 600 });
  await until(() => calls.length === 1); // in flight
  const restored = ops.handBack(ID);
  release();
  await restored;
  expect(AGENT_VIEWPORT).toEqual({ w: 1440, h: 813 }); // the 1440x900 launch window's page
  expect(calls).toEqual([["set", "viewport", "800", "600"], ["set", "viewport", "1440", "813"]]);
});

test("a closed session forgets its resize: nothing is restored", async () => {
  const r = rig();
  r.ops.resize(ws("a"), { id: ID, w: 800, h: 600 });
  await Bun.sleep(DEBOUNCE * 3);
  await r.ops.settled();
  r.ops.end(ID);
  await r.ops.handBack(ID);
  expect(r.calls.length).toBe(1);
});

test("tab passes the action to tabAction; a bad action is refused; one copy at a time per session", async () => {
  const seen: unknown[][] = [];
  const r = rig({ tabAction: async (_run, id, action, tab) => (seen.push([id, action, tab]), action === "close" ? { ok: false, error: "no tab t9 at /tmp/x" } : { ok: true }) });
  await r.ops.tab(ws("a"), { id: ID, action: "switch", tab: "t2" });
  await r.ops.tab(ws("a"), { id: ID, action: "close", tab: "t9" });
  await r.ops.tab(ws("a"), { id: ID, action: "explode" });
  expect(seen).toEqual([[ID, "switch", "t2"], [ID, "close", "t9"]]);
  expect(r.frames().map((f) => [f.ok, f.error])).toEqual([[true, undefined], [false, "no tab t9 at <path>"], [false, "action must be one of switch, new, close"]]);
  let release!: () => void;
  const gate = new Promise<void>((res) => (release = res));
  const sent: Frame[] = [];
  const second = createOps({ send: (_w, f) => void sent.push(f as Frame), run: () => async () => (await gate, { code: 0, out: evalOut("x"), err: "" }), gate: () => null, tabAction: async () => ({ ok: true }), ownerHolds: () => true });
  const first = second.copy(ws("a"), ID);
  await second.copy(ws("a"), ID);
  expect(sent).toEqual([{ type: "bopres", id: ID, op: "copy", ok: false, error: "busy: another copy is running" }]);
  release();
  await first;
  expect(sent.at(-1)).toEqual({ type: "bopres", id: ID, op: "copy", ok: true });
});

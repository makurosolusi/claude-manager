import { describe, expect, test } from "bun:test";
import { createHand, createShellLink } from "../src/web/components/workspace.shell.view.tsx";
import { DRAWN_STEP_BYTES, ManagersSocket, type ShellSend, type SocketLike } from "../src/web/lib/managers.socket.ts";
import { panes, split, type Layout } from "../src/web/lib/terminal.layout.ts";
import { closeShell, emptyShells, endTitle, reduceShells, shellStatus, type ShellInfo, type ShellsAction, type ShellsState } from "../src/web/lib/workspace.shells.ts";

// test-only fixtures
class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: any[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  recv(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const shell = (id: string, over: Partial<ShellInfo> = {}): ShellInfo => ({ id, root: "r", title: id, command: null, startedAt: "2026-12-11T00:00:00Z", state: "running", ports: [], ...over });
const run = (s: ShellsState, ...a: ShellsAction[]) => a.reduce(reduceShells, s);

describe("socket shell frames", () => {
  test("shsub, shresize and fsub are sent again after a reconnect; unsub forgets them", async () => {
    FakeSocket.all = [];
    const timers: (() => void)[] = [];
    const s = new ManagersSocket({ url: "ws://x", createSocket: (u) => new FakeSocket(u), getToken: async () => "t", setTimer: (fn) => timers.push(fn), clearTimer: () => {}, random: () => 0 });
    const last = () => FakeSocket.all.at(-1)!;
    await flush();
    last().onopen?.({});
    last().recv({ type: "ready" });
    s.shSubscribe("a");
    s.shSubscribe("a"); // once
    s.shSubscribe("b");
    expect(s.shSend({ type: "shresize", id: "a", cols: 90, rows: 20 })).toBe(true);
    s.fsSubscribe("root1");
    s.fsSubscribe("root1"); // a second view of the same root: counted, not sent again
    s.shUnsubscribe("b");
    expect(last().sent.slice(1)).toEqual([{ type: "shsub", id: "a", acks: true }, { type: "shsub", id: "b", acks: true }, { type: "shresize", id: "a", cols: 90, rows: 20 }, { type: "fsub", root: "root1" }, { type: "shunsub", id: "b" }]);

    last().readyState = 3;
    last().onclose?.({ code: 1006 });
    expect(s.shSend({ type: "shin", id: "a", data: "eA==" })).toBe(false); // dropped, never queued
    timers.at(-1)!();
    await flush();
    last().onopen?.({});
    last().recv({ type: "ready" });
    expect(last().sent.slice(1)).toEqual([{ type: "fsub", root: "root1" }, { type: "shsub", id: "a", acks: true }, { type: "shresize", id: "a", cols: 90, rows: 20 }]); // fsub first

    s.shRefresh("a"); // a fresh view asks for a new snapshot
    s.fsUnsubscribe("root1");
    expect(last().sent.at(-1)).toEqual({ type: "shsub", id: "a", acks: true }); // one view still wants the root
    s.fsUnsubscribe("root1");
    expect(last().sent.at(-1)).toEqual({ type: "funsub", root: "root1" });

    // taken twice: the first give-back says nothing, the second ends it, one more is nothing
    const from = last().sent.length;
    s.shUnsubscribe("a");
    expect(last().sent.length).toBe(from);
    s.shRefresh("a", true); // the view with the box is gone: its size is let go of, the shell stays watched
    s.shRefresh("a", true); // no size any more: only the picture
    s.shUnsubscribe("a");
    s.shUnsubscribe("a");
    s.shRefresh("a"); // not watched: nothing to ask for
    expect(last().sent.slice(from).map((f) => f.type)).toEqual(["shunsub", "shsub", "shsub", "shunsub"]);
    s.close();
  });

  test("drawn output is reported in steps, only for a watched shell, and counted anew after each shsub", async () => {
    FakeSocket.all = [];
    const s = new ManagersSocket({ url: "ws://x", createSocket: (u) => new FakeSocket(u), getToken: async () => "t", setTimer: () => 0, clearTimer: () => {}, random: () => 0 });
    await flush();
    const ws = FakeSocket.all[0]!;
    ws.onopen?.({});
    ws.recv({ type: "ready" });
    s.shSubscribe("a");
    const acks = () => ws.sent.filter((f) => f.type === "shack").map((f) => `${f.id} ${f.bytes}`);
    s.shDrawn("a", DRAWN_STEP_BYTES - 1);
    s.shDrawn("b", 1e6);
    expect(acks()).toEqual([]);
    s.shDrawn("a", 5);
    expect(acks()).toEqual([`a ${DRAWN_STEP_BYTES + 4}`]);
    s.shDrawn("a", DRAWN_STEP_BYTES - 1);
    s.shRefresh("a");
    s.shDrawn("a", 1);
    expect(acks()).toHaveLength(1);
    s.close();
  });
});

describe("one view of a shell (size holder and replay)", () => {
  function view(over: { log?: boolean; alternate?: boolean; takes?: boolean } = {}) {
    const sent: ShellSend[] = [];
    const state = { box: { cols: 100, rows: 30 } as { cols: number; rows: number } | null, mine: true, visible: true, acts: false, away: false, drawn: 0, parsed: (() => {}) as () => void };
    const t = {
      cols: 80, rows: 24, buffer: { active: { type: over.alternate ? "alternate" : "normal" } },
      resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; },
      wrote: [] as string[],
      write(d: Uint8Array | string, done?: () => void) { this.wrote.push(typeof d === "string" ? d : new TextDecoder().decode(d)); state.parsed = () => done?.(); },
    };
    const link = createShellLink({ t, takes: over.takes, socket: { shSend: (f) => (sent.push(f), true), shDrawn: (_id, n) => void (state.drawn += n) }, id: "a", acts: () => state.acts, isLog: () => !!over.log, away: () => state.away, grid: () => state.box, visible: () => state.visible, onMine: (m) => (state.mine = m) });
    const take = () => sent.splice(0).map((f) => (f.type === "shin" ? `in ${atob(f.data)}` : `${f.cols}x${f.rows}${f.claim ? " claim" : ""}`));
    return { t, link, state, take };
  }
  const snap = (cols: number, rows: number) => ({ data: btoa("\x1b[c"), cols, rows }); // ESC[c: a device attributes request

  test("another holds: draws its size, sends nothing; using the view claims first, then the key goes", () => {
    const v = view();
    v.link.size({ cols: 60, rows: 15, holder: "other" });
    v.link.fit();
    v.link.input("auto reply");
    expect([v.take(), v.t.cols, v.t.rows, v.state.mine]).toEqual([[], 60, 15, false]);
    v.link.claim();
    v.link.input("k");
    expect([v.take(), v.state.mine]).toEqual([["100x30 claim", "in k"], true]);
    v.link.claim(); // already mine
    v.link.size({ cols: 100, rows: 30, holder: "you" });
    expect(v.take()).toEqual([]);
  });

  test("while a window of its own has it: no size, no claim, no answer; back here all of them again", () => {
    const v = view();
    v.state.away = true;
    v.link.size({ cols: 60, rows: 15, holder: "other" });
    v.link.size({ cols: 60, rows: 15, holder: null });
    v.link.claim();
    v.link.fit();
    v.link.input("\x1b[1;1R"); // the answer to a cursor question
    expect(v.take()).toEqual([]);
    v.state.away = false;
    v.link.claim();
    v.link.fit();
    v.link.input("k");
    expect(v.take()).toEqual(["100x30", "in k"]);
  });

  test("claiming sends the size even when it did not change; a null holder asks without claim", () => {
    const v = view();
    v.link.size({ cols: 100, rows: 30, holder: "other" });
    v.link.claim();
    expect(v.take()).toEqual(["100x30 claim"]);
    v.link.size({ cols: 100, rows: 30, holder: "other" });
    v.link.size({ cols: 100, rows: 30, holder: null });
    expect(v.take()).toEqual(["100x30"]);
  });

  test("nothing xterm answers while a snapshot is written reaches the program", () => {
    const v = view();
    v.link.snapshot(snap(100, 30));
    v.link.input("\x1b[?1;2c");
    expect(v.take()).toEqual([]);
    v.state.parsed();
    expect(v.take()).toEqual([]); // not full screen: no redraw nudge
    v.link.input("x");
    expect(v.take()).toEqual(["in x"]);
  });

  test("a key or a paste while a snapshot is written is sent, and the snapshot is reported once it is drawn", () => {
    const v = view();
    v.link.snapshot(snap(100, 30));
    v.state.acts = true;
    v.link.input("\x03");
    v.state.acts = false;
    v.link.input("\x1b[?1;2c");
    expect([v.take(), v.state.drawn]).toEqual([["in \x03"], 0]);
    v.state.parsed();
    expect(v.state.drawn).toBe(3);
  });

  test("the hand: a key, a paste and what an input method hands over are the person's; what comes outside of them is not", async () => {
    const on: { type: string; fn: (e: object) => void; down: boolean }[] = [];
    const el = {
      addEventListener: (type: string, fn: never, down = false) => void on.push({ type, fn, down }),
      removeEventListener: (type: string, fn: never, down = false) => void on.splice(on.findIndex((l) => l.type === type && l.fn === fn && l.down === down), 1),
    };
    let event: { type: string } | undefined;
    const hand = createHand(el as never, () => event);
    const acts = (type?: string) => { event = type ? { type } : undefined; return hand.acts(); };
    expect([acts(), acts("message"), acts("keydown"), acts("paste"), acts("input")]).toEqual([false, false, true, true, true]);
    event = undefined;
    const seen: boolean[] = [];
    hand.as(() => seen.push(hand.acts()));
    expect(() => hand.as(() => { throw new Error("x"); })).toThrow("x");
    expect([seen, hand.acts()]).toEqual([[true], false]);
    // An event goes down through the hand, to xterm's box (which sets its timer), and up through the hand again.
    const pass = async (e: { type: string; keyCode?: number }) => {
      const read: boolean[] = [];
      const go = (down: boolean) => on.filter((l) => l.type === e.type && l.down === down).forEach((l) => l.fn(e));
      go(true);
      setTimeout(() => read.push(hand.acts()), 0);
      go(false);
      await new Promise((r) => setTimeout(r, 5));
      return [...read, hand.acts()];
    };
    expect(await pass({ type: "compositionend" })).toEqual([true, false]);
    expect(await pass({ type: "keydown", keyCode: 229 })).toEqual([true, false]);
    expect(await pass({ type: "keydown", keyCode: 65 })).toEqual([false, false]);
    hand.off();
    expect(on).toEqual([]);
  });

  test("two snapshots right after each other: the second empties the terminal in its turn, so nothing stands there twice", () => {
    const v = view();
    v.link.snapshot({ data: btoa("hello"), cols: 100, rows: 30 });
    v.link.snapshot({ data: btoa("hello"), cols: 100, rows: 30 });
    expect(v.t.wrote).toEqual(["\x1bc", "hello", "\x1bc", "hello"]);
  });

  test("a full-screen program at an unchanged size is made to draw again; a changed size is enough by itself", () => {
    const v = view({ alternate: true });
    v.link.snapshot(snap(100, 30));
    v.state.parsed();
    expect(v.take()).toEqual(["100x29", "100x30"]);
    v.link.snapshot(snap(80, 24));
    v.state.parsed();
    expect(v.take()).toEqual(["100x30"]);
    v.link.size({ cols: 80, rows: 24, holder: "other" });
    v.link.snapshot(snap(80, 24));
    v.state.parsed();
    expect(v.take()).toEqual([]);
  });

  test("a hidden view sends no size", () => {
    const v = view({ alternate: true });
    v.state.box = null;
    v.link.size({ cols: 100, rows: 30, holder: null });
    v.link.fit();
    v.link.snapshot(snap(100, 30));
    v.state.parsed();
    expect(v.take()).toEqual([]);
  });

  test("in a hidden browser tab a free size is left alone, and taken once the tab is in front and it is still free", () => {
    const v = view({ alternate: true });
    v.state.visible = false;
    v.link.size({ cols: 80, rows: 24, holder: null });
    v.link.snapshot(snap(80, 24));
    v.state.parsed();
    v.link.fit();
    expect([v.take(), v.t.cols]).toEqual([[], 80]);
    v.state.visible = true;
    v.link.fit();
    v.link.fit(); // asked for once
    expect(v.take()).toEqual(["100x30"]);
    v.state.visible = false;
    v.link.size({ cols: 80, rows: 24, holder: null });
    v.link.size({ cols: 80, rows: 24, holder: "other" }); // somebody took it meanwhile
    v.state.visible = true;
    v.link.fit();
    expect(v.take()).toEqual([]);
  });

  test("a view that takes: once, at the first size another one holds; never for a free or an own size", () => {
    for (const [first, sent] of [["other", "100x30 claim"], ["you", "100x30"], [null, "100x30"]] as const) {
      const v = view({ takes: true });
      v.link.size({ cols: 80, rows: 24, holder: first });
      expect([first, v.take()]).toEqual([first, [sent]]);
      v.link.size({ cols: 70, rows: 20, holder: "other" });
      v.link.fit();
      expect([first, v.take(), v.t.cols]).toEqual([first, [], 70]);
    }
  });

  test("an agent log fits its own box and sends nothing", () => {
    const v = view({ log: true });
    v.link.size({ cols: 60, rows: 15, holder: "other" });
    v.link.fit();
    v.link.input("k");
    expect([v.take(), v.t.cols, v.state.mine]).toEqual([[], 100, true]);
  });
});

describe("closing a shell (X4)", () => {
  test("a running command comes back to be asked about; `end` closes it; any other failure is thrown", async () => {
    const real = globalThis.fetch;
    const urls: string[] = [];
    let answer = () => Response.json({ error: "a command is still running in mango", code: "running", command: "sleep 300" }, { status: 409 });
    globalThis.fetch = (async (url: string) => {
      if (url === "/api/session") return Response.json({ token: "t", readOnly: false });
      urls.push(url);
      return answer();
    }) as never;
    try {
      expect(await closeShell("/p", "sh-1", false)).toBe("sleep 300");
      expect(endTitle("sleep 300")).toBe("sleep 300 is still running. End it?");
      expect(endTitle("")).toBe("A command is still running. End it?");
      answer = () => Response.json({ closed: true });
      expect(await closeShell("/p", "sh-1", true)).toBeNull();
      expect(urls.map((u) => u.includes("end=1"))).toEqual([false, true]);
      answer = () => Response.json({ error: "not found" }, { status: 404 });
      await expect(closeShell("/p", "sh-1", false)).rejects.toThrow("not found");
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("what is shown where", () => {
  const list = (...items: ShellInfo[]): ShellsAction => ({ type: "list", items });
  const where = (l: Layout) => panes(l).map((p) => `${p.tabs.join(",")}:${p.active}${p.id === l.focus ? "*" : ""}`);
  const [a, b, c] = [shell("a"), shell("b"), shell("c")];
  const one = run(emptyShells(), { type: "visible", on: true }, list(a, b));
  const two = run(one, list(a, b, c), { type: "select", id: "c", at: { pane: one.layout.focus, side: "right" } });

  test("a new shell asked for beside a pane gets its own part and the focus; the other stays shown", () => {
    expect([where(two.layout), two.active]).toEqual([["a,b:a", "c:c*"], "c"]);
  });

  test("the layout from before stays untouched until the list was read, then it takes the living shells", () => {
    const start = emptyShells(two.layout);
    expect([start.loaded, start.active, run(start, { type: "data", id: "a" }).layout === two.layout]).toEqual([false, "c", true]);
    const read = run(start, list(a, b, c));
    expect([read.loaded, read.layout === two.layout]).toEqual([true, true]);
    expect(where(run(read, list(a, b)).layout)).toEqual(["a,b:a*"]); // the last tab of a part ended: the part goes, the neighbour takes over
  });

  test("a shell asked for before it is listed is shown once it is, and only that once", () => {
    const early = run(emptyShells(), { type: "select", id: "b" });
    expect(early.active).toBeNull();
    const read = run(early, list(a, b));
    expect([read.active, read.wanted]).toEqual(["b", null]);
    expect(run(one, { type: "select", id: "gone" }, list(a, b), list(a, b, shell("gone"))).active).toBe("a");
  });

  test("a terminal an agent opens changes no focus and no shown tab, and its tab is marked", () => {
    const s = run(two, list(a, b, c, shell("d", { owner: { managerId: "m", name: "x" } })));
    expect([where(s.layout), s.activity]).toEqual([["a,b:a", "c,d:c*"], { d: true }]);
    expect(run(emptyShells(), list(shell("d", { owner: { managerId: "m", name: "x" } }))).activity).toEqual({}); // there before: not new
  });

  test("every shown shell counts as seen, but only the focused one while the others have no room", () => {
    expect(run(two, { type: "data", id: "a" }, { type: "data", id: "b" }, { type: "data", id: "c" }).activity).toEqual({ b: true });
    const alone = run(two, { type: "alone", on: true }, { type: "data", id: "a" });
    expect(alone.activity).toEqual({ a: true });
    expect(run(alone, { type: "alone", on: false }).activity).toEqual({});
  });

  test("an arrangement that changes nothing keeps the state", () => {
    expect(run(two, { type: "arrange", change: (l) => l })).toBe(two);
    expect(where(run(two, { type: "arrange", change: (l) => split(l, l.focus, "down", "b") }).layout)).toEqual(["a:a", "c:c", "b:b*"]);
  });
});

describe("shell markers", () => {
  const two = run(emptyShells(), { type: "list", items: [shell("a"), shell("b")] });

  test("the first listed shell is shown; a list without the active one falls back to the first", () => {
    expect(two.active).toBe("a");
    expect(run(two, { type: "select", id: "b" }, { type: "list", items: [shell("a")] }).active).toBe("a");
  });

  test("output marks a shell the owner is not looking at, and selecting it clears the dot", () => {
    const seen = run(two, { type: "visible", on: true }, { type: "data", id: "a" }, { type: "data", id: "b" });
    expect(seen.activity).toEqual({ b: true }); // a is in view
    expect(run(seen, { type: "select", id: "b" }).activity).toEqual({});
  });

  test("with the Terminal tab hidden, every shell marks, and showing the tab clears only the active one", () => {
    const s = run(two, { type: "data", id: "a" }, { type: "data", id: "b" }, { type: "data", id: "zzz" });
    expect(s.activity).toEqual({ a: true, b: true });
    expect(run(s, { type: "visible", on: true }).activity).toEqual({ b: true });
  });

  test("exit records the code, marks the tab and reads as exited", () => {
    const s = run(two, { type: "visible", on: true }, { type: "exit", id: "b", code: 2, signal: null });
    const b = s.items.find((i) => i.id === "b")!;
    expect(b.state).toBe("exited");
    expect(b.exit).toEqual({ code: 2, signal: null });
    expect(s.activity).toEqual({ b: true });
    expect(shellStatus(b, true)).toBe("exited with code 2");
    expect(shellStatus(shell("c"), true)).toBe("new output");
    expect(shellStatus(shell("c"), false)).toBe("running");
  });

  test("a background tab gets the dot from output and keeps it until it is selected", () => {
    const s = run(two, { type: "visible", on: true }, { type: "data", id: "b" }, { type: "data", id: "a" });
    expect(s.activity).toEqual({ b: true });
    expect(run(s, { type: "visible", on: false }, { type: "visible", on: true }).activity).toEqual({ b: true }); // showing the tab clears only the active shell
    expect(run(s, { type: "select", id: "b" }).activity).toEqual({});
  });

  test("an exited shell stays listed as exited with its signal, and a list reload keeps the marker only for shells still listed", () => {
    const s = run(two, { type: "exit", id: "a", code: null, signal: "SIGHUP" });
    expect(shellStatus(s.items[0]!, false)).toBe("exited by SIGHUP");
    expect(s.items.map((i) => i.state)).toEqual(["exited", "running"]);
    expect(run(s, { type: "list", items: [s.items[1]!] }).activity).toEqual({});
  });

  test("an unknown action leaves the state as it is", () => {
    expect(reduceShells(two, { type: "sh.exit", id: "a" } as unknown as ShellsAction)).toBe(two);
  });

  test("a port hint adds one badge per port; other hints add none", () => {
    const hint = (port: number): ShellsAction => ({ type: "hint", id: "a", hint: { kind: "port", port, url: `http://localhost:${port}` } });
    const s = run(two, hint(5173), hint(5173), hint(3000), { type: "hint", id: "a", hint: { kind: "test-fail", text: "x" } });
    expect(s.items[0]!.ports).toEqual([5173, 3000]);
    expect(s.items[1]!.ports).toEqual([]);
  });
});

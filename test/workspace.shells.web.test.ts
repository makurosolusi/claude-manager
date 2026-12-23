import { describe, expect, test } from "bun:test";
import { ManagersSocket, type SocketLike } from "../src/web/lib/managers.socket.ts";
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
    expect(last().sent.slice(1)).toEqual([{ type: "shsub", id: "a" }, { type: "shsub", id: "b" }, { type: "shresize", id: "a", cols: 90, rows: 20 }, { type: "fsub", root: "root1" }, { type: "shunsub", id: "b" }]);

    last().readyState = 3;
    last().onclose?.({ code: 1006 });
    expect(s.shSend({ type: "shin", id: "a", data: "eA==" })).toBe(false); // dropped, never queued
    timers.at(-1)!();
    await flush();
    last().onopen?.({});
    last().recv({ type: "ready" });
    expect(last().sent.slice(1)).toEqual([{ type: "fsub", root: "root1" }, { type: "shsub", id: "a" }, { type: "shresize", id: "a", cols: 90, rows: 20 }]); // fsub first

    s.shSubscribe("a", true); // a fresh view asks for a new snapshot
    s.fsUnsubscribe("root1");
    expect(last().sent.at(-1)).toEqual({ type: "shsub", id: "a" }); // one view still wants the root
    s.fsUnsubscribe("root1");
    expect(last().sent.at(-1)).toEqual({ type: "funsub", root: "root1" });
    s.close();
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

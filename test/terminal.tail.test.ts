import { expect, test } from "bun:test";
import { Terminal } from "@xterm/xterm";
import { ManagersSocket, type SocketLike } from "../src/web/lib/managers.socket.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { emptyLayout, sync } from "../src/web/lib/terminal.layout.ts";
import { activeShell, HOLD_MS, lastLines, pickShell, readChoice, writeChoice, type Shown } from "../src/web/lib/terminal.tail.ts";

/** An xterm that is never opened, as the widget uses it. */
async function read(data: string, cols = 40, rows = 10): Promise<string[]> {
  const t = new Terminal({ cols, rows, scrollback: 200 });
  await new Promise<void>((done) => t.write(data, done));
  const lines = lastLines(t.buffer.active);
  t.dispose();
  return lines;
}

test("the last 8 lines that are not blank, without colour codes", async () => {
  const data = Array.from({ length: 30 }, (_, i) => `\x1b[31mline ${i}\x1b[0m\r\n\r\n`).join("");
  expect(await read(data)).toEqual(Array.from({ length: 8 }, (_, i) => `line ${22 + i}`));
});

test("a line the terminal wrapped is one line again, its spaces kept", async () => {
  const long = `${"word ".repeat(60)}end`;
  expect(await read(`${long}\r\n`)).toEqual([long]);
});

test("a full-screen program gives its screen, each row once", async () => {
  expect(await read("shell prompt\r\n\x1b[?1049h\x1b[2J\x1b[Hfirst\x1b[3;1H~\x1b[1;1Hfirst")).toEqual(["first", "~"]);
});

test("nothing written gives no lines", async () => {
  expect(await read("")).toEqual([]);
});

const base = { ids: ["a", "b"], choice: null, shown: null, output: new Map<string, number>(), fallback: null, now: 10_000 };

test("without output: the panel's active shell, else the first; none without shells", () => {
  expect(pickShell(base)).toEqual({ id: "a", since: 10_000 });
  expect(pickShell({ ...base, fallback: "b" })!.id).toBe("b");
  expect(pickShell({ ...base, fallback: "gone" })!.id).toBe("a");
  expect(pickShell({ ...base, ids: [] })).toBeNull();
  expect(activeShell(sync(emptyLayout(), [{ id: "x" }, { id: "y" }]))).toBe("x");
  expect(activeShell(emptyLayout())).toBeNull();
});

test("another shell's output switches at once after the hold, not before", () => {
  const shown: Shown = { id: "a", since: 10_000 };
  const output = new Map([["b", 11_000]]);
  expect(pickShell({ ...base, shown, output, now: 10_000 + HOLD_MS - 1 })).toBe(shown);
  expect(pickShell({ ...base, shown, output, now: 10_000 + HOLD_MS })).toEqual({ id: "b", since: 15_000 });
});

test("two that print all the time do not flicker", () => {
  let shown: Shown | null = null;
  const switches: number[] = [];
  const output = new Map<string, number>();
  for (let now = 0; now <= 30_000; now += 250) {
    output.set((now / 250) % 2 ? "a" : "b", now);
    const next: Shown = pickShell({ ...base, shown, output, now })!;
    if (next.id !== shown?.id) switches.push(now);
    shown = next;
  }
  expect(switches.length).toBeGreaterThan(1);
  for (let i = 1; i < switches.length; i++) expect(switches[i]! - switches[i - 1]!).toBeGreaterThanOrEqual(HOLD_MS);
});

test("his choice wins over output; a closed one is automatic again", () => {
  const output = new Map([["b", 20_000]]);
  expect(pickShell({ ...base, choice: "a", output, now: 60_000 })!.id).toBe("a");
  expect(pickShell({ ...base, choice: "gone", output, now: 60_000 })!.id).toBe("b");
});

test("a socket with its own page id says it in hello, so it never takes the page's voice line", async () => {
  const sent: string[] = [];
  const socket = new ManagersSocket({
    url: "ws://test", page: "term-p1", getToken: async () => "test-only",
    createSocket: () => { const ws: SocketLike = { readyState: 1, send: (d) => void sent.push(String(d)), close: () => {}, onopen: null, onmessage: null, onclose: null }; queueMicrotask(() => ws.onopen?.(undefined)); return ws; },
  });
  await Bun.sleep(0);
  expect(JSON.parse(sent[0]!)).toEqual({ type: "hello", token: "test-only", page: "term-p1" });
  socket.close();
});

test("with a saved order that lacks it, the Terminal card joins right after what runs", () => {
  const all = ["work", "now", "terminal", "notes"] as const;
  expect(orderCards(["work", "now", "notes"], all)).toEqual([...all]);
  expect(orderCards(["notes", "work"], all)).toEqual(["notes", "work", "now", "terminal"]);
  expect(orderCards(["notes", "terminal", "now", "work"], all)).toEqual(["notes", "terminal", "now", "work"]);
});

test("the choice is kept per project, and Automatic forgets it", () => {
  const store = new Map<string, string>();
  const before = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } as Storage;
  try {
    writeChoice("p1", "api");
    expect([readChoice("p1"), readChoice("p2")]).toEqual(["api", null]);
    writeChoice("p1", null);
    expect(readChoice("p1")).toBeNull();
  } finally {
    globalThis.localStorage = before;
  }
});

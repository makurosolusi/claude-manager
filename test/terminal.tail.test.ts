import { expect, test } from "bun:test";
import { Terminal } from "@xterm/xterm";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { emptyLayout, sync } from "../src/web/lib/terminal.layout.ts";
import { takeTail, type TailSocket } from "../src/web/lib/terminal.live.ts";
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

test("the card on a terminal that floods: whenever there is something to read it has lines, through every new picture, and all of it is reported as drawn", async () => {
  const on = new Map<string, (f: object) => void>();
  let drawn = 0;
  const socket = { on: (type: string, fn: (f: object) => void) => (on.set(type, fn), () => on.delete(type)), shSubscribe: () => true, shUnsubscribe() {}, shRefresh() {}, shDrawn: (_id: string, n: number) => void (drawn += n) };
  const tail = takeTail(socket as unknown as TailSocket, "flood", () => new Terminal({ cols: 40, rows: 10, scrollback: 200 }));
  const data = "y\r\n".repeat(80_000);
  const seen: number[] = [];
  for (let i = 0; i < 6; i++) {
    on.get("sh.snapshot")!({ id: "flood", data: btoa(data), cols: 40, rows: 10 });
    on.get("sh.data")!({ id: "flood", data: btoa("y\r\n") });
    const goal = drawn + data.length + 3;
    for (let n = 0; drawn < goal && n < 5000; n++) { // looks in between xterm's slices too
      const t = tail.read();
      if (t) seen.push(lastLines(t.buffer.active).length);
      await Bun.sleep(1);
    }
    expect(drawn).toBe(goal);
  }
  const t = tail.read();
  expect(t && lastLines(t.buffer.active)).toEqual(Array(8).fill("y"));
  expect(seen.every((n) => n === 8)).toBe(true);
  tail.off();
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

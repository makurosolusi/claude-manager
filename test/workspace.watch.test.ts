import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { watchedRoots, watchRoot, WATCH_DEBOUNCE_MS } from "../src/server/workspace.watch.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SETTLE_MS = WATCH_DEBOUNCE_MS * 4;
const tmpRoot = (name: string) => {
  const root = join(realpathSync(ctx.home), name);
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "node_modules", "x"), { recursive: true });
  return root;
};

describe("watchRoot", () => {
  test("a burst is one batch, ignored folders are silent, off closes the watcher", async () => {
    const root = tmpRoot("w1");
    const batches: [string[], boolean][] = [];
    const off = watchRoot(root, (paths, overflow) => batches.push([paths, overflow]));
    await Bun.sleep(100); // let the watcher attach
    writeFileSync(join(root, "src", "a.ts"), "1");
    writeFileSync(join(root, "src", "b.ts"), "2");
    writeFileSync(join(root, "node_modules", "x", "i.js"), "3");
    await Bun.sleep(SETTLE_MS);
    expect(batches).toHaveLength(1);
    expect(batches[0]![0].sort()).toEqual(expect.arrayContaining(["src/a.ts", "src/b.ts"]));
    expect(batches[0]![0].some((p) => p.includes("node_modules"))).toBe(false);
    expect(batches[0]![1]).toBe(false);

    off();
    expect(watchedRoots()).toBe(0);
    writeFileSync(join(root, "src", "c.ts"), "4");
    await Bun.sleep(SETTLE_MS);
    expect(batches).toHaveLength(1);
  });

  test("two subscribers share one watcher, which closes with the last one", async () => {
    const root = tmpRoot("w2");
    let [a, b] = [0, 0];
    const offA = watchRoot(root, () => a++);
    const offB = watchRoot(root, () => b++);
    expect(watchedRoots()).toBe(1);
    await Bun.sleep(100);
    writeFileSync(join(root, "src", "a.ts"), "1");
    await Bun.sleep(SETTLE_MS);
    expect([a, b]).toEqual([1, 1]);
    offA();
    expect(watchedRoots()).toBe(1);
    offB();
    expect(watchedRoots()).toBe(0);
  });

  test("more than 200 paths are cut and flagged as overflow", async () => {
    const root = tmpRoot("w3");
    let got: [string[], boolean] | null = null;
    const off = watchRoot(root, (p, o) => (got = [p, o]));
    await Bun.sleep(100);
    for (let i = 0; i < 230; i++) writeFileSync(join(root, "src", `f${i}.ts`), "x");
    await Bun.sleep(SETTLE_MS);
    off();
    expect(got![0]).toHaveLength(200);
    expect(got![1]).toBe(true);
  });
});

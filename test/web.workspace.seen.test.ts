import { expect, test } from "bun:test";

// The real useSeen hook in a child process with a minimal React stand-in (so the mock cannot leak into other test files)
// and a fake localStorage: mounting with the panel closed must not move the "last opened" time.

const run = async (opens: boolean[]): Promise<{ stored: string; marks: number }> => {
  const script = `
    import { mock } from "bun:test";
    const real = (await import("react")).default;
    let ref, marks = 0;
    mock.module("react", () => ({
      ...real,
      useState: (init) => { if (init instanceof Function) init = init(); return [init, () => {}]; },
      useRef: (v) => (ref ??= { current: v }),
      useEffect: (f) => { f(); },
    }));
    const m = new Map([["seen", "1000"]]);
    globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { marks++; m.set(k, v); } };
    const { useSeen } = await import(${JSON.stringify(new URL("../src/web/lib/workspace.floats.use.ts", import.meta.url).pathname)});
    for (const o of ${JSON.stringify(opens)}) useSeen("seen", o);
    console.log(JSON.stringify({ stored: m.get("seen"), marks }));
  `;
  const p = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "inherit", env: { ...process.env } });
  return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!);
};

test("mounting with the panel closed keeps the seen time (a reload does not clear the badge)", async () => {
  expect(await run([false])).toEqual({ stored: "1000", marks: 0 });
});

test("opening and then closing the panel moves the seen time each time", async () => {
  const r = await run([false, true, false]);
  expect(r.marks).toBe(2);
  expect(Number(r.stored)).toBeGreaterThan(1000);
});

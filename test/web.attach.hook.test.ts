import { expect, test } from "bun:test";

// The real useAttachments hook in a child process with a minimal React stand-in (so the mock cannot leak into other test
// files) and a stubbed URL: every preview URL created is revoked exactly once by remove, clear and unmount.

const run = async (steps: string): Promise<{ created: string[]; revoked: string[]; items: number }> => {
  const script = `
    import { mock } from "bun:test";
    let items = [], cleanups = [];
    const real = (await import("react")).default;
    mock.module("react", () => ({
      ...real,
      useState: (init) => { if (init instanceof Function) init = init(); const isItems = Array.isArray(init); return [isItems ? items : init, (v) => { if (isItems) items = v instanceof Function ? v(items) : v; }]; },
      useRef: (v) => ({ current: v }),
      useEffect: (f) => { const c = f(); if (c) cleanups.push(c); },
    }));
    const created = [], revoked = [];
    let n = 0;
    URL.createObjectURL = () => { const u = "blob:" + ++n; created.push(u); return u; };
    URL.revokeObjectURL = (u) => { revoked.push(u); };
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t" }));
    globalThis.XMLHttpRequest = class { upload = {}; open() {} setRequestHeader() {} send() {} };
    const { useAttachments } = await import(${JSON.stringify(new URL("../src/web/lib/workspace.attach.ts", import.meta.url).pathname)});
    const png = (name) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
    const hook = () => useAttachments("root");
    let h = hook();
    await h.add([png("a.png"), png("b.png")]);
    h = hook();
    ${steps}
    console.log(JSON.stringify({ created, revoked, items: items.length }));
  `;
  const p = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "inherit", env: { ...process.env } });
  return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!);
};

test("one preview URL is created per image, once, even though the list updater is pure", async () => {
  const r = await run("");
  expect(r.created).toEqual(["blob:1", "blob:2"]);
  expect(r.revoked).toEqual([]);
  expect(r.items).toBe(2);
});

test("remove revokes only that chip's preview", async () => {
  const r = await run("h.remove(items[0].key);");
  expect(r.revoked).toEqual(["blob:1"]);
  expect(r.items).toBe(1);
});

test("clear revokes every preview", async () => {
  const r = await run("h.clear();");
  expect(r.revoked.sort()).toEqual(["blob:1", "blob:2"]);
  expect(r.items).toBe(0);
});

test("unmount revokes the previews still attached", async () => {
  const r = await run("for (const c of cleanups) c();");
  expect(r.revoked.sort()).toEqual(["blob:1", "blob:2"]);
});

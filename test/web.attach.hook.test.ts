import { expect, test } from "bun:test";

// The real useAttachments hook in a child process with a minimal React stand-in (so the mock cannot leak into other test
// files) and a stubbed URL: every preview URL created is revoked exactly once by remove, clear and unmount.

const run = async (steps: string): Promise<{ created: string[]; revoked: string[]; items: number; numbers: number[][]; seen: unknown[] }> => {
  const script = `
    import { mock } from "bun:test";
    let items = [], cleanups = [];
    const refs = []; // kept from one render to the next, as React does; the hook's one effect runs on mount only
    let at = 0;
    const real = (await import("react")).default;
    mock.module("react", () => ({
      ...real,
      useState: (init) => { if (init instanceof Function) init = init(); const isItems = Array.isArray(init); return [isItems ? items : init, (v) => { if (isItems) items = v instanceof Function ? v(items) : v; }]; },
      useRef: (v) => (refs[at++] ??= { current: v }),
      useEffect: (f) => { if (cleanups.length) return; const c = f(); if (c) cleanups.push(c); },
    }));
    const created = [], revoked = [];
    let n = 0;
    URL.createObjectURL = () => { const u = "blob:" + ++n; created.push(u); return u; };
    URL.revokeObjectURL = (u) => { revoked.push(u); };
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t" }));
    const sent = []; // each upload waits until the test answers it
    globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    let aborts = 0;
    const answer = (xhr, status, body) => { xhr.status = status; xhr.responseText = JSON.stringify(body); xhr.onload(); };
    globalThis.XMLHttpRequest = class { upload = {}; open(method, url) { this.url = url; } setRequestHeader() {} abort() { aborts++; } send() { sent.push({ url: this.url, ok: (id) => answer(this, 201, { id }), fail: () => answer(this, 415, { error: "not a picture" }), drop: () => this.onerror() }); } };
    const tick = () => Bun.sleep(5);
    const see = () => items.map((a) => [a.key, a.id ?? null, a.preview, a.status]);
    const seen = [];
    const { useAttachments } = await import(${JSON.stringify(new URL("../src/web/lib/workspace.attach.ts", import.meta.url).pathname)});
    const png = (name) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
    const hook = () => { at = 0; return useAttachments("root"); };
    let h = hook();
    const numbers = [h.add([png("a.png"), png("b.png")])];
    h = hook();
    ${steps}
    console.log(JSON.stringify({ created, revoked, items: items.length, numbers, seen }));
    process.exit(0); // an upload that is waiting to try again would keep this process alive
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

test("add says which numbers the pictures got: two adds before a render go on counting, a refused or other file gets none", async () => {
  const r = await run(`
    numbers.push(h.add([new File([], "empty.png", { type: "image/png" }), png("c.png")]));
    numbers.push(h.add([new File(["x"], "a.pdf", { type: "application/pdf" }), png("d.png")]));`);
  expect(r.numbers).toEqual([[1, 2], [3], [4]]);
});

test("restore says how many pictures were there before", async () => {
  const r = await run(`numbers.push([h.restore([{ id: "s1" }]), h.restore([{ id: "s1" }])]);`);
  expect(r.numbers).toEqual([[1, 2], [2, 3]]);
  expect(r.items).toBe(3);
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

/** Both pictures are up (s1, s2), then the first is drawn on. */
const DRAWN = `
    await tick(); sent[0].ok("s1"); await tick(); sent[1].ok("s2"); await tick();
    h = hook(); h.redraw("a1", new Blob(["drawn"], { type: "image/png" })); await tick();`;

test("a drawn copy takes the picture's place and number; Undo puts the picture back; its first preview lives until then", async () => {
  const r = await run(`${DRAWN}
    seen.push(see()); sent[2].ok("s3"); await tick(); seen.push(see(), items[0].name, [...revoked]);
    hook().undoDraw("a1"); seen.push(see(), "original" in items[0] && items[0].original);`);
  const second = ["a2", "s2", "blob:2", "done"];
  expect(r.seen.slice(0, 4)).toEqual([[["a1", null, "blob:3", "uploading"], second], [["a1", "s3", "blob:3", "done"], second], "a.png", []]);
  expect(r.seen[4]).toEqual([["a1", "s1", "blob:1", "done"], second]);
  expect(r.revoked).toEqual(["blob:3"]);
});

test("a drawn copy that cannot be saved gives the picture back, never a failed one; an answer after Undo changes nothing", async () => {
  const failed = await run(`${DRAWN} sent[2].fail(); await tick(); seen.push(see()[0]);`);
  expect(failed.seen).toEqual([["a1", "s1", "blob:1", "done"]]);
  const late = await run(`${DRAWN} hook().undoDraw("a1"); sent[2].ok("s3"); await tick(); seen.push(see()[0]);`);
  expect(late.seen).toEqual([["a1", "s1", "blob:1", "done"]]);
});

test("drawn on twice, sent or removed: every preview is freed once", async () => {
  const r = await run(`${DRAWN} sent[2].ok("s3"); await tick(); hook().redraw("a1", new Blob(["again"], { type: "image/png" })); await tick(); hook().clear();`);
  expect(r.created).toEqual(["blob:1", "blob:2", "blob:3", "blob:4"]);
  expect(r.revoked.sort()).toEqual(["blob:1", "blob:2", "blob:3", "blob:4"]);
});

test("a dropped connection leaves the chip uploading and waiting; the same picture twice has two upload ids", async () => {
  const r = await run(`
    await tick(); h.add([png("a.png")]); await tick();
    sent[0].drop(); await tick(); seen.push([items[0].status, items[0].waiting]);
    sent[1].drop(); await tick(); // one part at a time: each drop lets the next picture send
    seen.push(new Set(sent.map((s) => new URL(s.url, "http://x").searchParams.get("upload"))).size);`);
  expect(r.seen).toEqual([["uploading", true], 3]);
});

test("removing, clearing or undoing a drawing stops the upload: the request is aborted and nothing more is sent", async () => {
  // Removing the picture on the way lets the waiting one send; clearing takes that one out of line too.
  for (const [stop, requests] of [["h.remove(items[0].key);", 2], ["h.clear();", 1]] as const) {
    const r = await run(`await tick(); ${stop} await tick(); seen.push(aborts, sent.length);`);
    expect(r.seen).toEqual([1, requests]);
  }
  const drawn = await run(`${DRAWN} sent[2].drop(); await tick(); hook().undoDraw("a1"); await Bun.sleep(1100); seen.push(sent.length, "waiting" in items[0] && items[0].waiting);`);
  expect(drawn.seen).toEqual([3, null]);
});

test("unmount revokes the previews still attached", async () => {
  const r = await run("for (const c of cleanups) c();");
  expect(r.revoked.sort()).toEqual(["blob:1", "blob:2"]);
});

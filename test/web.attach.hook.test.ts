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
    globalThis.XMLHttpRequest = class { upload = {}; open(method, url) { this.url = url; } setRequestHeader() {} abort() { aborts++; } send(body) { sent.push({ url: this.url, bytes: body.byteLength, got: (received) => answer(this, 200, { received }), ok: (id) => answer(this, 201, { id }), fail: () => answer(this, 415, { error: "not a picture" }), drop: () => this.onerror() }); } };
    /** Waits for what must happen, however slow the machine; \`tick\` only gives what must NOT happen a chance to. */
    const until = async (met) => { const end = Date.now() + 3000; while (!met()) { if (Date.now() > end) throw new Error("still waiting after 3 s for " + met); await Bun.sleep(1); } };
    const tick = () => Bun.sleep(5);
    const sends = (count) => until(() => sent.length >= count);
    const see = () => items.map((a) => [a.key, a.id ?? null, a.preview, a.status]);
    const seen = [];
    await import(${JSON.stringify(new URL("../src/web/lib/picture.small.ts", import.meta.url).pathname)}); // the hook downloads it at its first picture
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

/** Both pictures are up (s1, s2). */
const UP = `
    await sends(1); sent[0].ok("s1"); await sends(2); sent[1].ok("s2"); await until(() => items.every((a) => a.status === "done"));`;

/** Both pictures are up, then the first is drawn on. */
const DRAWN = `${UP}
    h = hook(); h.redraw("a1", new Blob(["drawn"], { type: "image/png" })); await sends(3);`;

test("a drawn copy takes the picture's place and number; Undo puts the picture back; its first preview lives until then", async () => {
  const r = await run(`${DRAWN}
    seen.push(see()); sent[2].ok("s3"); await until(() => items[0].id === "s3"); seen.push(see(), items[0].name, [...revoked]);
    hook().undoDraw("a1"); seen.push(see(), "original" in items[0] && items[0].original);`);
  const second = ["a2", "s2", "blob:2", "done"];
  expect(r.seen.slice(0, 4)).toEqual([[["a1", null, "blob:3", "uploading"], second], [["a1", "s3", "blob:3", "done"], second], "a.png", []]);
  expect(r.seen[4]).toEqual([["a1", "s1", "blob:1", "done"], second]);
  expect(r.revoked).toEqual(["blob:3"]);
});

test("a drawn copy that cannot be saved gives the picture back, never a failed one; an answer after Undo changes nothing", async () => {
  const failed = await run(`${DRAWN} sent[2].fail(); await until(() => items[0].status !== "uploading"); seen.push(see()[0]);`);
  expect(failed.seen).toEqual([["a1", "s1", "blob:1", "done"]]);
  const late = await run(`${DRAWN} hook().undoDraw("a1"); sent[2].ok("s3"); await tick(); seen.push(see()[0]);`);
  expect(late.seen).toEqual([["a1", "s1", "blob:1", "done"]]);
});

test("drawn on twice, sent or removed: every preview is freed once", async () => {
  const r = await run(`${DRAWN} sent[2].ok("s3"); await until(() => items[0].id === "s3"); hook().redraw("a1", new Blob(["again"], { type: "image/png" })); await sends(4); hook().clear();`);
  expect(r.created).toEqual(["blob:1", "blob:2", "blob:3", "blob:4"]);
  expect(r.revoked.sort()).toEqual(["blob:1", "blob:2", "blob:3", "blob:4"]);
});

test("a dropped connection leaves the chip uploading and waiting; the same picture twice has two upload ids", async () => {
  const r = await run(`
    await sends(1); h.add([png("a.png")]);
    sent[0].drop(); await until(() => items[0].waiting); seen.push([items[0].status, items[0].waiting]);
    await sends(2); sent[1].drop(); await sends(3); // one part at a time: each drop lets the next picture send
    seen.push(new Set(sent.map((s) => new URL(s.url, "http://x").searchParams.get("upload"))).size);`);
  expect(r.seen).toEqual([["uploading", true], 3]);
});

test("removing, clearing or undoing a drawing stops the upload: the request is aborted and nothing more is sent", async () => {
  // Removing the picture on the way lets the waiting one send; clearing takes that one out of line too.
  for (const [stop, requests] of [["h.remove(items[0].key);", 2], ["h.clear();", 1]] as const) {
    const r = await run(`await sends(1); ${stop} await sends(${requests}); await tick(); seen.push(aborts, sent.length);`);
    expect(r.seen).toEqual([1, requests]);
  }
  const drawn = await run(`${DRAWN} sent[2].drop(); await until(() => items[0].waiting); hook().undoDraw("a1"); await Bun.sleep(1100); seen.push(sent.length, "waiting" in items[0] && items[0].waiting);`);
  expect(drawn.seen).toEqual([3, null]);
});

/** Both small pictures are up; then a browser that copies a large picture into 100000 bytes of WebP (more than one part), after `held` is let go. */
const SHRINKS = `${UP}
    let encoded = 0, held, hold = false;
    globalThis.createImageBitmap = async () => ({ width: 10, height: 10, close() {} });
    document.createElement = () => ({ getContext: () => ({ drawImage() {} }), toBlob: (done, type) => { encoded++; const go = () => done(new Blob([new Uint8Array(100000)], { type })); if (hold) held = go; else go(); } });
    const big = new File([new Uint8Array(200000)], "shot.png", { type: "image/png" });
    const query = (s, k) => new URL(s.url, "http://x").searchParams.get(k);`;

test("a large chat picture goes as its copy, the chip keeps the original, and a retry sends the same bytes without encoding again", async () => {
  const r = await run(`${SHRINKS}
    h = hook(); numbers.push(h.add([big])); await sends(3);
    sent[2].got(sent[2].bytes); await sends(4); sent[3].drop(); await sends(5);
    seen.push(sent.slice(2).map((s) => [query(s, "name"), query(s, "size"), query(s, "offset"), s.bytes]), encoded, [items[2].name, items[2].file.name, items[2].file.size]);`);
  expect(r.seen).toEqual([
    [["shot.webp", "100000", "0", 65536], ["shot.webp", "100000", "65536", 34464], ["shot.webp", "100000", "65536", 34464]],
    1,
    ["shot.png", "shot.png", 200000],
  ]);
  expect(r.numbers).toEqual([[1, 2], [3]]);
});

test("a project file goes as it is, and a chip removed while its copy is made sends nothing and says nothing", async () => {
  const file = await run(`${SHRINKS}
    h = hook(); h.add([new File([new Uint8Array(200000)], "data.bin")]); await sends(3);
    seen.push(query(sent[2], "name"), query(sent[2], "size"), encoded);`);
  expect(file.seen).toEqual(["data.bin", "200000", 0]);
  const gone = await run(`${SHRINKS}
    hold = true; h = hook(); h.add([big]); await until(() => held); hook().remove(items[2].key); held(); await tick();
    seen.push(sent.length, encoded, items.map((a) => a.status));`);
  expect(gone.seen).toEqual([2, 1, ["done", "done"]]);
});

/** A browser whose decoder refuses `bad.png`, answers `slow.png` only when `release` is called, and whose encoder gives 1 MB of WebP. */
const OVER_LIMIT = `${UP}
    let release;
    globalThis.createImageBitmap = async (f) => {
      if (f.name === "bad.png") throw new Error("not a picture");
      if (f.name === "slow.png") await new Promise((r) => { release = r; });
      return { width: 100, height: 100, close() {} };
    };
    document.createElement = () => ({ getContext: () => ({ drawImage() {} }), toBlob: (done, type) => done(new Blob([new Uint8Array(1024 * 1024)], { type })) });
    const huge = (name) => new File([new Uint8Array(5 * 1024 * 1024)], name, { type: "image/png" });
    const query = (s, k) => new URL(s.url, "http://x").searchParams.get(k);
    /** Lets every part of what has been asked for through, until the chip at \`i\` is done. */
    const finish = async (i) => { let k = 2; while (items[i].status === "uploading") { await sends(k + 1); const s = sent[k++]; const end = Number(query(s, "offset")) + s.bytes; if (end < Number(query(s, "size"))) s.got(end); else s.ok("up-" + query(s, "name")); await tick(); } };`;

test("a 5 MB screenshot shows as uploading while it is made smaller, then is ready, with no message", async () => {
  const r = await run(`${OVER_LIMIT}
    h = hook(); h.add([huge("image.png")]); seen.push(items[2].status); await finish(2);
    seen.push(items[2].status, items[2].id, items[2].error ?? null, Number(query(sent[2], "size")));`);
  expect(r.seen).toEqual(["uploading", "done", "up-image.webp", null, 1024 * 1024]);
});

test("a big file that is no picture fails on its own chip; the others stay usable", async () => {
  const r = await run(`${OVER_LIMIT}
    h = hook(); h.add([huge("bad.png")]); await until(() => items[2].status === "error");
    seen.push(items.map((a) => a.status), items[2].error, sent.length);`);
  expect(r.seen).toEqual([["done", "done", "error"], "bad.png could not be made small enough to send (5.0 MB).", 2]);
});

test("a chip removed while it is scaled down sends nothing", async () => {
  const r = await run(`${OVER_LIMIT}
    h = hook(); h.add([huge("slow.png")]); await until(() => release); hook().remove(items[2].key); release(); await Bun.sleep(30);
    seen.push(sent.length, items.length);`);
  expect(r.seen).toEqual([2, 2]);
});

test("two big pictures pasted at once both arrive, in the order pasted, also when the second is ready first", async () => {
  const r = await run(`${OVER_LIMIT}
    h = hook(); numbers.push(h.add([huge("slow.png"), huge("fast.png")])); await until(() => release);
    await finish(3); release(); let k = sent.length;
    while (items[2].status === "uploading") { await sends(k + 1); const s = sent[k++]; const end = Number(query(s, "offset")) + s.bytes; if (end < Number(query(s, "size"))) s.got(end); else s.ok("up-" + query(s, "name")); await tick(); }
    seen.push(items.slice(2).map((a) => [a.name, a.status, a.id]));`);
  expect(r.seen).toEqual([[["slow.png", "done", "up-slow.webp"], ["fast.png", "done", "up-fast.webp"]]]);
  expect(r.numbers).toEqual([[1, 2], [3, 4]]);
});

test("unmount revokes the previews still attached", async () => {
  const r = await run("for (const c of cleanups) c();");
  expect(r.revoked.sort()).toEqual(["blob:1", "blob:2"]);
});

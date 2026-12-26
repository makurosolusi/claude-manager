import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { blobPath, putBlob, recordRows } from "../src/attachments/attachments.store.ts";
import { shotsDir } from "../src/browser/browser.paths.ts";
import { clampArea, cropPng, pixels } from "../src/proofs/proofs.crop.ts";
import { addProof } from "../src/proofs/proofs.host.ts";
import { newestProof } from "../src/proofs/proofs.store.ts";
import { pageKeyOf, projectHashOf } from "../src/proofs/proofs.shot.note.ts";
import { parseProof, type ProofShareArgs } from "../src/proofs/proofs.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const NOW = Date.UTC(2026, 11, 20, 12);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** When the helper run of the work began. */
const BEGAN = NOW - 60 * MIN;

/** A picture of one flat colour, so each `shade` has its own bytes. */
async function flat(shade: number, width = 100, height = 80): Promise<Uint8Array<ArrayBuffer>> {
  const raw = Buffer.alloc(54 + width * height * 4, shade);
  raw.fill(0, 0, 54);
  raw.write("BM");
  raw.writeUInt32LE(raw.length, 2);
  raw.writeUInt32LE(54, 10);
  raw.writeUInt32LE(40, 14);
  raw.writeInt32LE(width, 18);
  raw.writeInt32LE(height, 22);
  raw.writeUInt16LE(1, 26);
  raw.writeUInt16LE(32, 28);
  return new Uint8Array(await new Bun.Image(raw).png().bytes());
}

async function rig() {
  const proj = join(realpathSync(ctx.home), "proj");
  mkdirSync(proj, { recursive: true });
  mkdirSync(shotsDir(), { recursive: true });
  const db = openTasksDb(join(ctx.app, "tasks", "tasks.db"));
  const file = (title: string, parentId?: number) => upsertTask(db, { source: "owner", project: "p1", cwd: proj, title, parentId }, "owner:loopback", NOW - 2 * 60 * MIN).task.id;
  const request = file("Tidy the page");
  const step = file("The step", request);
  upsertRun(db, { managerId: "m1", runKey: "r1", taskId: step, agentId: "a1", name: "coder", role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: BEGAN });
  const logs: string[] = [];
  const d = { db, host: { list: () => [{ id: "m1", projectKey: "p1", cwd: proj }] as never }, now: () => NOW, log: (l: string) => void logs.push(l) };
  const put = (path: string, bytes: Uint8Array, at: number, note?: Record<string, unknown>) => {
    writeFileSync(path, bytes);
    utimesSync(path, at / 1000, at / 1000);
    if (note) writeFileSync(`${path}.json`, JSON.stringify({ v: 1, at, page: "local/account", size: "100x80", scheme: "light", project: projectHashOf("p1"), ...note }));
    return path;
  };
  const shot = async (name: string, at: number, shade: number, note: Record<string, unknown> = {}) => put(join(shotsDir(), `${name}.png`), await flat(shade), at, note);
  const after = put(join(shotsDir(), "after.png"), await flat(200), NOW - MIN, {});
  const attach = async (uuid: string, at: number, shade: number, width = 100) => {
    const bytes = await flat(shade, width);
    const sha = Bun.SHA256.hash(bytes, "hex");
    putBlob(sha, bytes);
    recordRows([{ uuid, idx: 0, manager_id: "m1", session_id: "s1", kind: "user", sha, mime: "image/png", name: null, bytes: bytes.length, by: "loopback", at }]);
    db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES ('m1','p1',?,'chat',?,'x',?,'filed',?)", [proj, uuid, at, request]);
    return sha;
  };
  const share = (over: Partial<ProofShareArgs> = {}) => addProof(d, { managerId: "m1", task: step, after, caption: "The page", ...over });
  /** The first pixel's red of a stored picture. */
  const shadeOf = async (file: string) => firstPixel((await pixels(new Uint8Array(readFileSync(file)))).png);
  return { proj, db, d, logs, request, step, shot, put, after, attach, share, shadeOf };
}

/** Red of the top left pixel: a 1x1 cut holds one row, its filter byte then the pixel. */
function firstPixel(png: Uint8Array): number {
  const one = Buffer.from(cropPng(png, { x: 0, y: 0, width: 1, height: 1 }));
  const at = one.indexOf("IDAT");
  return inflateSync(one.subarray(at + 4, at + 4 + one.readUInt32BE(at - 4)))[1]!;
}

const near = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThan(4);

test("the page key drops host and port of a loopback address and never shows a query value", () => {
  const key = pageKeyOf("http://localhost:3000/a/b?token=sekret#/route?id=42")!;
  expect(pageKeyOf("http://127.0.0.1:5173/a/b?token=sekret#/route?id=42")).toBe(key);
  expect(pageKeyOf("http://[::1]:80/a/b?token=sekret#/route?id=42")).toBe(key);
  expect(key).toStartWith("local/a/b#/route ");
  expect(key).not.toMatch(/sekret|42|3000|localhost/);
  expect(pageKeyOf("http://localhost/a/b?token=other#/route?id=42")).not.toBe(key);
  expect(pageKeyOf("https://example.com/x#access_token=abc")).not.toContain("abc");
  expect(pageKeyOf("https://example.com/x")).toBe("https://example.com/x");
  expect(pageKeyOf("about:blank")).toBeNull();
});

describe("a share without `before`", () => {
  test("takes the newest shot of the same page from before the work began", async () => {
    const r = await rig();
    await r.shot("older", BEGAN - 30 * MIN, 10);
    await r.shot("newest", BEGAN - 10 * MIN, 20);
    await r.shot("during", BEGAN + MIN, 30);
    await r.shot("other-page", BEGAN - MIN, 40, { page: "local/else" });
    await r.shot("other-size", BEGAN - MIN, 50, { size: "90x80" });
    await r.shot("dark", BEGAN - MIN, 60, { scheme: "dark" });
    await r.shot("same-bytes", BEGAN - MIN, 200);
    const proof = await r.share();
    expect(proof.before!.at).toBe(BEGAN - 10 * MIN);
    near(await r.shadeOf(proof.before!.file), 20);
    expect(proof.beforeFrom).toBeUndefined();
    expect(proof.note).toContain("earlier screenshot of the same page");
    // The retry gets the stored proof, even when a newer candidate has turned up.
    await r.shot("late", BEGAN - 5 * MIN, 70);
    expect(await r.share()).toEqual(proof);
  });

  test("never a shot of another project, or one whose note names none", async () => {
    const r = await rig();
    await r.shot("other-project", BEGAN - 10 * MIN, 20, { project: projectHashOf("p2") });
    await r.shot("old-note", BEGAN - 5 * MIN, 30, { project: undefined });
    expect((await r.share()).before).toBeUndefined();
    // Both notes alike is not enough: they must name the task's project.
    await r.shot("pair", BEGAN - MIN, 40, { project: projectHashOf("p2") });
    const after = r.put(join(shotsDir(), "after2.png"), await flat(210), NOW - MIN, { project: projectHashOf("p2") });
    expect((await r.share({ after, caption: "Elsewhere" })).before).toBeUndefined();
    await r.shot("mine", BEGAN - 20 * MIN, 50, { project: projectHashOf("p1--claude-worktrees-agent-1") });
    expect((await r.share({ caption: "Mine" })).before!.at).toBe(BEGAN - 20 * MIN);
  });

  test("the proof says its picture's size, and a bad size is no proof", async () => {
    const r = await rig();
    const proof = await r.share();
    expect([proof.width, proof.height]).toEqual([100, 80]);
    expect(newestProof(r.db, [r.step])).toEqual(proof);
    expect(parseProof(JSON.stringify({ ...proof, width: "100" }))).toBeNull();
    const { width: _w, height: _h, ...old } = proof;
    expect(parseProof(JSON.stringify(old))).toEqual(old);
  });

  test("a shot older than a week is left alone", async () => {
    const r = await rig();
    await r.shot("stale", NOW - 8 * DAY, 10);
    expect((await r.share()).before).toBeUndefined();
  });

  test("else the newest picture the owner attached to the request, labelled as his", async () => {
    const r = await rig();
    await r.shot("during", BEGAN + MIN, 30);
    await r.attach("u-1", BEGAN - 20 * MIN, 80);
    await r.attach("u-2", BEGAN - 10 * MIN, 90);
    const proof = await r.share();
    expect([proof.beforeFrom, proof.before!.at]).toEqual(["owner", BEGAN - 10 * MIN]);
    near(await r.shadeOf(proof.before!.file), 90);
    expect(proof.note).toContain("the owner attached");
    expect(parseProof(JSON.stringify(proof))).toEqual(proof);
    const { note: _, ...stored } = proof;
    expect(newestProof(r.db, [r.step])).toEqual(stored);
  });

  test("nothing found, or a source that fails, shares without one and says why in the log", async () => {
    const r = await rig();
    const sha = await r.attach("u-1", BEGAN - 10 * MIN, 90);
    writeFileSync(blobPath(sha), "changed");
    const proof = await r.share();
    expect([proof.before, proof.note]).toEqual([undefined, undefined]);
    expect(r.logs.join("\n")).toContain("its content changed");
    expect(r.logs.join("\n")).toContain("no earlier picture found");
  });

  test('"none" switches the search off', async () => {
    const r = await rig();
    await r.shot("newest", BEGAN - 10 * MIN, 20);
    const proof = await r.share({ before: "none" });
    expect([proof.before, proof.note]).toEqual([undefined, undefined]);
    expect((await r.share()).before).toBeDefined();
  });

  test("an older database gets the new column", async () => {
    const r = await rig();
    r.db.run("ALTER TABLE task_proofs DROP COLUMN part");
    r.db.close();
    const again = openTasksDb(join(ctx.app, "tasks", "tasks.db"));
    expect(again.query<{ name: string }, []>("PRAGMA table_info(task_proofs)").all().map((c) => c.name)).toContain("part");
  });
});

describe("area", () => {
  const area = { x: 20, y: 10, width: 50, height: 40 };
  const sizeOf = async (file: string) => {
    const { width, height } = await new Bun.Image(readFileSync(file)).metadata();
    return `${width}x${height}`;
  };

  test("crops both pictures when `before` has the same size, and is stored as a part", async () => {
    const r = await rig();
    await r.shot("newest", BEGAN - 10 * MIN, 20);
    const proof = await r.share({ area });
    expect([await sizeOf(proof.after.file), await sizeOf(proof.before!.file), proof.part]).toEqual(["50x40", "50x40", true]);
    expect(newestProof(r.db, [r.step])!.part).toBe(true);
    expect(await r.share({ area })).toEqual(proof);
    expect((await r.share()).cmProof).not.toBe(proof.cmProof);
  });

  test("a `before` of another size stays whole, given or found", async () => {
    const r = await rig();
    await r.attach("u-1", BEGAN - 10 * MIN, 90, 120);
    const found = await r.share({ area });
    expect(await sizeOf(found.before!.file)).toBe("120x80");
    const given = await r.share({ area, before: r.put(join(r.proj, "b.png"), await flat(5, 60, 60), NOW) });
    expect([await sizeOf(given.after.file), await sizeOf(given.before!.file)]).toEqual(["50x40", "60x60"]);
  });

  test("is clamped to the picture; too small, outside or on a video is refused", async () => {
    const r = await rig();
    expect(clampArea({ x: -10, y: 30, width: 500, height: 500 }, 100, 80)).toEqual({ x: 0, y: 30, width: 100, height: 50 });
    for (const bad of [{ x: 0, y: 0, width: 39, height: 60 }, { x: 70, y: 0, width: 60, height: 60 }, { x: 200, y: 0, width: 60, height: 60 }]) {
      await expect(r.share({ area: bad })).rejects.toThrow("at least 40 px");
    }
    await expect(r.share({ area: { x: 0, y: 0 } as never })).rejects.toThrow("needs the numbers");
    await expect(r.share({ after: join(r.proj, "a.mp4"), area })).rejects.toThrow("not with a video");
    expect(existsSync(join(ctx.app, "proofs"))).toBe(false);
  });

  test("the cut holds exactly the asked pixels", async () => {
    const width = 6, height = 5;
    // Red grows along x, green along y; a BMP's rows run from the bottom up and its pixels are BGRA.
    const bmp = Buffer.alloc(54 + width * height * 4);
    bmp.write("BM");
    bmp.writeUInt32LE(bmp.length, 2);
    for (const [value, at] of [[54, 10], [40, 14], [width, 18], [height, 22]] as const) bmp.writeUInt32LE(value, at);
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(32, 28);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) bmp.set([0, y * 40, x * 30, 255], 54 + ((height - 1 - y) * width + x) * 4);
    const cut = cropPng((await pixels(new Uint8Array(bmp))).png, { x: 2, y: 1, width: 3, height: 2 });
    const back = await new Bun.Image(cut).metadata();
    expect([back.width, back.height]).toEqual([3, 2]);
    expect(await firstPixel(cut)).toBe(60);
  });
});

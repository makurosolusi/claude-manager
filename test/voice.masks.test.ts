import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { indexSignature } from "../src/secrets/secrets.index.ts";
import { createMasks, MASKS_FRESH_MS, MASKS_KEEP_MS } from "../src/voice/voice.masks.ts";
import { useTempHome } from "./test.home.ts";

// The values masked before anything is spoken, read ahead of a reply (T-2345).

useTempHome();
type Found = Record<string, string | null>;

/** `index` stands for the signature of the index file; each read waits until the test answers it. */
function rig() {
  const r = { t: 0, index: "1", reads: [] as { answer: (f: Found) => void; fail: (e: Error) => void }[], log: [] as string[] };
  const masks = createMasks({
    read: () => {
      const { promise, resolve, reject } = Promise.withResolvers<Map<string, string | null>>();
      r.reads.push({ answer: (f) => resolve(new Map(Object.entries(f))), fail: reject });
      return promise;
    },
    signature: () => r.index, now: () => r.t, log: (l) => void r.log.push(l),
  });
  /** A first read is done. */
  const known = async (f: Found) => {
    const first = masks.values();
    r.reads[0]!.answer(f);
    return first;
  };
  return Object.assign(r, { masks, known });
}

test("read once ahead, used at once, read anew ahead when a minute old and waited for when ten minutes old", async () => {
  const h = rig();
  h.masks.ahead();
  h.masks.ahead(); // one read at a time
  const first = h.masks.values();
  expect(h.reads).toHaveLength(1);
  h.reads[0]!.answer({ a: "one" });
  expect(await first).toEqual(["one"]);

  h.t = MASKS_FRESH_MS - 1;
  h.masks.ahead();
  expect(h.reads).toHaveLength(1);
  h.t++;
  expect(await h.masks.values()).toEqual(["one"]); // the new ones are on their way
  expect(h.reads).toHaveLength(2);
  h.reads[1]!.answer({ a: "one", b: "two" });
  await Bun.sleep(0);
  expect(await h.masks.values()).toEqual(["one", "two"]);

  h.t += MASKS_KEEP_MS;
  const late = h.masks.values();
  h.reads[2]!.answer({ a: "three" });
  expect(await late).toEqual(["three"]);
  expect(h.log).toEqual([]);
});

test("a read that fails ahead is quiet and tried again; the caller who needs the values hears of it", async () => {
  const h = rig();
  h.masks.ahead();
  h.reads[0]!.fail(new Error("locked"));
  await Bun.sleep(0);
  const asked = h.masks.values();
  expect(h.reads).toHaveLength(2);
  h.reads[1]!.fail(new Error("locked"));
  await expect(asked).rejects.toThrow("locked");
});

test("a value saved 5 s after the last read: the next reply waits for the new read and masks it; two callers share that read", async () => {
  const h = rig();
  await h.known({ a: "one" });
  h.t = 5000;
  h.index = "2";
  let got: readonly string[] | null = null;
  const asked = h.masks.values().then((v) => (got = v));
  const other = h.masks.values();
  await Bun.sleep(0);
  expect(got).toBeNull();
  expect(h.reads).toHaveLength(2);
  h.reads[1]!.answer({ a: "one", b: "two" });
  await asked;
  expect(got!).toEqual(["one", "two"]);
  expect(await other).toEqual(["one", "two"]);
});

test("`ahead` starts the new read after a save, and a value saved while a read runs is read after it, whichever answers first", async () => {
  const h = rig();
  h.masks.ahead();
  const early = h.masks.values();
  h.index = "2";
  h.masks.ahead();
  expect(h.reads).toHaveLength(2);
  h.reads[1]!.answer({ a: "one", b: "two" });
  await Bun.sleep(0);
  h.reads[0]!.answer({ a: "one" });
  expect(await early).toEqual(["one", "two"]);
  expect(await h.masks.values()).toEqual(["one", "two"]);
  expect(h.reads).toHaveLength(2);
});

test("a name that times out keeps its last known value; a name gone from the index does not", async () => {
  const h = rig();
  await h.known({ a: "one", b: "two", c: "three" });
  h.index = "2";
  const second = h.masks.values();
  h.reads[1]!.answer({ a: "one", b: null, c: "new" });
  expect(await second).toEqual(["one", "two", "new"]);
  h.index = "3";
  const third = h.masks.values();
  h.reads[2]!.answer({ a: null, c: "new" });
  expect(await third).toEqual(["one", "new"]);
  expect(h.log).toEqual([]);
});

test("names that were never readable are one log line per run, with their number only", async () => {
  const h = rig();
  expect(await h.known({ hidden: null, other: null, a: "one" })).toEqual(["one"]);
  h.index = "2";
  const again = h.masks.values();
  h.reads[1]!.answer({ hidden: null, a: "one" });
  await again;
  expect(h.log).toEqual(["voice replies: 2 saved secrets could not be read, so only known key patterns are masked"]);
});

test("an index that can't be read any more: what was known stays masked, said once, and it is tried again at the next reply", async () => {
  const h = rig();
  await h.known({ a: "one" });
  h.index = "2";
  for (const i of [1, 2]) {
    const asked = h.masks.values();
    h.reads[i]!.fail(new Error("invalid JSON"));
    expect(await asked).toEqual(["one"]);
  }
  expect(h.log).toHaveLength(1);
});

test("the index file: missing is a signature too, and every write changes it", () => {
  const file = join(appDir(), "secrets.json");
  mkdirSync(appDir(), { recursive: true });
  rmSync(file, { force: true });
  const missing = indexSignature();
  expect(indexSignature()).toBe(missing);
  writeFileSync(file, "{}");
  const empty = indexSignature();
  expect(empty).not.toBe(missing);
  writeFileSync(file, `{"a":{}}`);
  expect(indexSignature()).not.toBe(empty);
});

test("index missing: no values and no error", async () => {
  const h = rig();
  h.index = "ENOENT";
  expect(await h.known({})).toEqual([]);
  expect(h.log).toEqual([]);
});

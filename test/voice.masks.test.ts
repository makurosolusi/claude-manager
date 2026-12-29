import { expect, test } from "bun:test";
import { createMasks, MASKS_FRESH_MS, MASKS_KEEP_MS } from "../src/voice/voice.masks.ts";

// The values masked before anything is spoken, read ahead of a reply (T-2345).

function rig() {
  const r = { t: 0, reads: [] as PromiseWithResolvers<string[]>[] };
  const masks = createMasks(() => (r.reads.push(Promise.withResolvers<string[]>()), r.reads.at(-1)!.promise), () => r.t);
  return Object.assign(r, { masks });
}

test("read once ahead, used at once, read anew ahead when a minute old and waited for when ten minutes old", async () => {
  const h = rig();
  h.masks.ahead();
  h.masks.ahead(); // one read at a time
  const first = h.masks.values();
  expect(h.reads).toHaveLength(1);
  h.reads[0]!.resolve(["one"]);
  expect(await first).toEqual(["one"]);

  h.t = MASKS_FRESH_MS - 1;
  h.masks.ahead();
  expect(h.reads).toHaveLength(1);
  h.t++;
  expect(await h.masks.values()).toEqual(["one"]); // the new ones are on their way
  expect(h.reads).toHaveLength(2);
  h.reads[1]!.resolve(["one", "two"]);
  await Bun.sleep(0);
  expect(await h.masks.values()).toEqual(["one", "two"]);

  h.t += MASKS_KEEP_MS;
  const late = h.masks.values();
  h.reads[2]!.resolve(["three"]);
  expect(await late).toEqual(["three"]);
});

test("a read that fails ahead is quiet and tried again; the caller who needs the values hears of it", async () => {
  const h = rig();
  h.masks.ahead();
  h.reads[0]!.reject(new Error("locked"));
  await Bun.sleep(0);
  const asked = h.masks.values();
  expect(h.reads).toHaveLength(2);
  h.reads[1]!.reject(new Error("locked"));
  await expect(asked).rejects.toThrow("locked");
});

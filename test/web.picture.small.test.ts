import { expect, test } from "bun:test";
import { smallPicture, type SmallDeps } from "../src/web/lib/picture.small.ts";

const KB = 1024;
const picture = (type = "image/png", size = 1000 * KB, name = "shot.png") => new File([new Uint8Array(size)], name, { type });

const MB = 1024 * KB;

interface Fake {
  webp?: number | null | ((width: number, height: number) => number);
  width?: number;
  height?: number;
  jpeg?: number;
  noWebp?: boolean;
  alpha?: number;
  noContext?: boolean;
  drawThrows?: boolean;
  hang?: boolean;
  limitMs?: number;
}

/** A browser whose encoder gives blobs of the asked sizes; `seen` records what was done to it. */
function browser(o: Fake = {}) {
  const seen = { decoded: 0, closed: 0, encoded: [] as [string, number][], size: [0, 0], sizes: [] as [number, number][], filled: [] as string[], options: undefined as ImageBitmapOptions | undefined };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => (o.noContext ? null : {
      fillStyle: "",
      fillRect(this: { fillStyle: string }) { seen.filled.push(this.fillStyle); },
      drawImage: () => { if (o.drawThrows) throw new Error("no memory"); },
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, o.alpha ?? 255]) }),
    }),
    toBlob(done: (b: Blob | null) => void, type: string, quality: number) {
      seen.encoded.push([type, quality]);
      seen.size = [this.width, this.height];
      if (o.hang) return;
      if (o.webp === null) return done(null);
      if (o.noWebp && type === "image/webp") return done(new Blob([new Uint8Array(10)], { type: "image/png" }));
      seen.sizes.push([this.width, this.height]);
      const webp = typeof o.webp === "function" ? o.webp(this.width, this.height) : o.webp;
      done(new Blob([new Uint8Array((type === "image/webp" ? webp : o.jpeg) ?? 100 * KB)], { type }));
    },
  };
  const deps: SmallDeps = {
    decode: async (_file, options) => {
      seen.decoded++;
      seen.options = options;
      return { width: o.width ?? 1964, height: o.height ?? 894, close: () => { seen.closed++; } } as ImageBitmap;
    },
    canvas: () => canvas as unknown as HTMLCanvasElement,
    limitMs: o.limitMs,
  };
  return { seen, deps };
}

test("a large PNG or JPEG goes as a WebP of the same pixel size, turned upright", async () => {
  for (const [type, name, sent] of [["image/png", "shot.png", "shot.webp"], ["image/jpeg", "a.b.JPEG", "a.b.webp"], ["image/png", "at 10.30", "at 10.30.webp"]] as const) {
    const { seen, deps } = browser();
    const out = await smallPicture(picture(type, 1000 * KB, name), deps);
    expect([out.name, out.type, out.size]).toEqual([sent, "image/webp", 100 * KB]);
    expect(seen.encoded).toEqual([["image/webp", 0.9]]);
    expect(seen.size).toEqual([1964, 894]);
    expect(seen.options).toEqual({ imageOrientation: "from-image" });
    expect(seen.closed).toBe(1);
  }
});

test("a small picture, a GIF and a WebP are not even decoded", async () => {
  for (const file of [picture("image/png", 150 * KB), picture("image/gif"), picture("image/webp")]) {
    const { seen, deps } = browser();
    expect(await smallPicture(file, deps)).toBe(file);
    expect(seen.decoded).toBe(0);
  }
});

test("the copy is used only when it is at most 80% of the original", async () => {
  const file = picture("image/png", 1000 * KB);
  expect((await smallPicture(file, browser({ webp: 800 * KB }).deps)).size).toBe(800 * KB);
  expect(await smallPicture(file, browser({ webp: 800 * KB + 1 }).deps)).toBe(file);
});

test("without WebP an opaque picture goes as JPEG under the same rule, a transparent one as it is", async () => {
  const file = picture();
  const ok = browser({ noWebp: true });
  const out = await smallPicture(file, ok.deps);
  expect([out.name, out.type, out.size]).toEqual(["shot.jpg", "image/jpeg", 100 * KB]);
  expect(ok.seen.encoded).toEqual([["image/webp", 0.9], ["image/jpeg", 0.9]]);
  expect(await smallPicture(file, browser({ noWebp: true, jpeg: 900 * KB }).deps)).toBe(file);
  const clear = browser({ noWebp: true, alpha: 254 });
  expect(await smallPicture(file, clear.deps)).toBe(file);
  expect(clear.seen.encoded.length).toBe(1);
});

test("a transparent PNG keeps its transparency in WebP", async () => {
  expect((await smallPicture(picture(), browser({ alpha: 0 }).deps)).type).toBe("image/webp");
});

test("whatever fails or hangs, the original goes and the bitmap is closed", async () => {
  const file = picture();
  for (const o of [{ noContext: true }, { drawThrows: true }, { webp: null }, { hang: true, limitMs: 20 }] satisfies Fake[]) {
    const { seen, deps } = browser(o);
    expect(await smallPicture(file, deps)).toBe(file);
    expect(seen.closed).toBe(1);
  }
  expect(await smallPicture(file, { ...browser().deps, decode: () => Promise.reject(new Error("not a picture")) })).toBe(file);
});

test("a decoder that answers after the limit still has its bitmap closed", async () => {
  const { seen, deps } = browser();
  const slow: SmallDeps = { ...deps, limitMs: 10, decode: async (f, o) => { await Bun.sleep(40); return deps.decode(f, o); } };
  const file = picture();
  expect(await smallPicture(file, slow)).toBe(file);
  await Bun.sleep(60);
  expect(seen.closed).toBe(1);
});

const LIMIT = 3.75 * MB;
/** An encoder whose output grows with the canvas: `perPixel` bytes for each pixel. */
const byArea = (perPixel: number) => (width: number, height: number) => Math.round(width * height * perPixel);

test("a 5.2 MB screenshot goes as its copy at the same size, without scaling", async () => {
  const { seen, deps } = browser({ webp: 600 * KB });
  const out = await smallPicture(picture("image/png", 5.2 * MB, "image.png"), deps);
  expect([out.name, out.size, seen.sizes]).toEqual(["image.webp", 600 * KB, [[1964, 894]]]);
});

test("a 48 megapixel photo never gets a canvas over the limit and ends under the model's", async () => {
  const { seen, deps } = browser({ width: 8000, height: 6000, webp: byArea(0.6) });
  const out = await smallPicture(picture("image/jpeg", 30 * MB, "photo.jpg"), deps);
  expect(out.name).toBe("photo.webp");
  expect(out.size).toBeLessThanOrEqual(LIMIT);
  for (const [w, h] of seen.sizes) expect(w * h).toBeLessThanOrEqual(16_777_216);
  expect(seen.closed).toBe(seen.decoded);
});

test("a very long picture keeps each side within what a canvas and WebP hold", async () => {
  const { seen, deps } = browser({ width: 60_000, height: 200, webp: 100 * KB });
  await smallPicture(picture("image/png", 5 * MB), deps);
  expect(seen.sizes).toEqual([[16_383, 54]]);
});

test("each step scales the decoded original further until it fits; one that never fits is refused", async () => {
  const steps = browser({ webp: byArea(20) });
  const out = await smallPicture(picture("image/gif", 5 * MB, "a.gif"), steps.deps);
  expect(out.size).toBeLessThanOrEqual(LIMIT);
  expect(steps.seen.sizes.length).toBeGreaterThan(1);
  expect(steps.seen.decoded).toBe(1);
  const never = browser({ webp: 4 * MB });
  await expect(smallPicture(picture("image/png", 5 * MB, "big.png"), never.deps)).rejects.toThrow("big.png could not be made small enough to send (5.0 MB).");
  expect(never.seen.sizes.length).toBe(1 + 6); // the same-size copy, then six steps
});

test("a 4 MB GIF becomes a still WebP; a 1 MB one goes as it is", async () => {
  const big = browser({ webp: 200 * KB });
  const out = await smallPicture(picture("image/gif", 4 * MB, "move.gif"), big.deps);
  expect([out.name, out.type]).toEqual(["move.webp", "image/webp"]);
  const small = picture("image/gif", MB, "move.gif");
  expect(await smallPicture(small, browser().deps)).toBe(small);
});

test("a 200 KB PNG is copied as before and a 100 KB one is untouched, whatever the limit", async () => {
  expect((await smallPicture(picture("image/png", 200 * KB), browser({ webp: 100 * KB }).deps)).name).toBe("shot.webp");
  const tiny = picture("image/png", 100 * KB);
  expect(await smallPicture(tiny, browser().deps)).toBe(tiny);
});

test("a browser without WebP scales down to JPEG on white, a transparent picture too", async () => {
  const { seen, deps } = browser({ noWebp: true, alpha: 0, jpeg: MB });
  const out = await smallPicture(picture("image/png", 5 * MB), deps);
  expect([out.name, out.type]).toEqual(["shot.jpg", "image/jpeg"]);
  expect(seen.filled).toEqual(["#fff"]);
});

test("a big file that is no picture, a blank canvas and a hanging encoder are refused with words", async () => {
  const file = picture("image/png", 5 * MB, "fake.png");
  const text = "fake.png could not be made small enough to send (5.0 MB).";
  const noPicture: SmallDeps = { ...browser().deps, decode: () => Promise.reject(new Error("not a picture")) };
  await expect(smallPicture(file, noPicture)).rejects.toThrow(text);
  await expect(smallPicture(file, browser({ webp: null }).deps)).rejects.toThrow(text);
  await expect(smallPicture(file, { ...browser({ hang: true, limitMs: 10 }).deps, shrinkLimitMs: 20 })).rejects.toThrow(text);
});

test("the limit can be another one, as for notes", async () => {
  const file = picture("image/png", 8 * MB);
  const { deps } = browser({ webp: 7 * MB });
  expect(await smallPicture(file, deps, 10 * MB)).toBe(file);
  expect((await smallPicture(picture("image/png", 12 * MB), browser({ webp: 6 * MB }).deps, 10 * MB)).size).toBe(6 * MB);
});

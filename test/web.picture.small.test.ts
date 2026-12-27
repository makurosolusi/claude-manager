import { expect, test } from "bun:test";
import { smallPicture, type SmallDeps } from "../src/web/lib/picture.small.ts";

const KB = 1024;
const picture = (type = "image/png", size = 1000 * KB, name = "shot.png") => new File([new Uint8Array(size)], name, { type });

interface Fake {
  webp?: number | null;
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
  const seen = { decoded: 0, closed: 0, encoded: [] as [string, number][], size: [0, 0], options: undefined as ImageBitmapOptions | undefined };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => (o.noContext ? null : {
      drawImage: () => { if (o.drawThrows) throw new Error("no memory"); },
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, o.alpha ?? 255]) }),
    }),
    toBlob(done: (b: Blob | null) => void, type: string, quality: number) {
      seen.encoded.push([type, quality]);
      seen.size = [this.width, this.height];
      if (o.hang) return;
      if (o.webp === null) return done(null);
      if (o.noWebp && type === "image/webp") return done(new Blob([new Uint8Array(10)], { type: "image/png" }));
      done(new Blob([new Uint8Array((type === "image/webp" ? o.webp : o.jpeg) ?? 100 * KB)], { type }));
    },
  };
  const deps: SmallDeps = {
    decode: async (_file, options) => {
      seen.decoded++;
      seen.options = options;
      return { width: 1964, height: 894, close: () => { seen.closed++; } } as ImageBitmap;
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

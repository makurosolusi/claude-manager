import { describe, expect, test } from "bun:test";
import { pictureBox } from "../src/web/components/people.file.tsx";
import { outgoing, type Picked } from "../src/web/components/people.preview.tsx";
import { fitInto, pastedFiles, pictureType, preparePicture, stripPng, thumbView, UNREADABLE, type Painter } from "../src/web/lib/people.picture.ts";

test("paste: pictures and copied files are taken, a copied table stays text", () => {
  const png = new File(["x"], "image.png", { type: "image/png" });
  const data = (files: File[], text: string) => ({ files: files as unknown as FileList, getData: () => text });
  expect(pastedFiles(data([png], ""))).toEqual([png]);
  expect(pastedFiles(data([new File(["x"], "plan.pdf")], "plan.pdf"))).toHaveLength(1);
  expect(pastedFiles(data([png], "A\tB\n1\t2"))).toEqual([]);
  expect(pastedFiles(data([], "words"))).toEqual([]);
});

test("a preview from the other side is shown only when its bytes are a picture", () => {
  expect(thumbView(btoa("<svg onload=alert(1)>"))).toBeNull();
  expect(thumbView("not base64!")).toBeNull();
  expect(pictureType(new TextEncoder().encode("<html>"))).toBeNull();
});

describe("pictures before they are sent", () => {
  const drawn: { width: number; height: number; quality: number }[] = [];
  const painter = (width: number, height: number, bytesOf: (edge: number) => number = (e) => e * 20): Painter => ({
    decode: async () => ({ width, height }),
    jpeg: async (_p, size, quality) => { drawn.push({ ...size, quality }); return new Blob([new Uint8Array(bytesOf(Math.max(size.width, size.height)))], { type: "image/jpeg" }); },
  });
  const chunk = (type: string, body = "") => { const b = new Uint8Array(12 + body.length); new DataView(b.buffer).setUint32(0, body.length); b.set(new TextEncoder().encode(type + body), 4); return b; };
  const png = (...chunks: Uint8Array[]) => new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), ...chunks]));

  test("a photo becomes a JPEG of at most 2048 px with a preview that fits", async () => {
    drawn.length = 0;
    const r = await preparePicture(new File(["exif GPS"], "IMG_1.HEIC", { type: "image/heic" }), painter(4032, 3024, (e) => e * 40));
    expect(r.file.name).toBe("IMG_1.jpg");
    expect(r.file.type).toBe("image/jpeg");
    expect(await r.file.text()).not.toContain("GPS");
    expect(drawn.at(-1)).toMatchObject({ width: 2048, height: 1536 });
    expect(atob(r.thumb!).length).toBeLessThanOrEqual(12 * 1024);
    expect(fitInto({ width: 100, height: 50 }, 2048)).toEqual({ width: 100, height: 50 });
  });
  test("a small PNG stays a PNG but loses its hidden fields; a big one becomes a JPEG", async () => {
    const small = png(chunk("IHDR", "x".repeat(13)), chunk("eXIf", "GPS here"), chunk("tEXt", "Location"), chunk("IDAT", "data"), chunk("IEND"));
    const r = await preparePicture(new File([small], "shot.png", { type: "image/png" }), painter(800, 600));
    expect(r.file.type).toBe("image/png");
    const text = await r.file.text();
    expect(text).toContain("IDAT");
    expect(text).not.toContain("GPS");
    expect(text).not.toContain("Location");
    expect(stripPng(small.slice(0, 30))).toBeNull();
    const big = await preparePicture(new File([new Uint8Array(2 * 1024 * 1024)], "big.png", { type: "image/png" }), painter(800, 600));
    expect(big.file.name).toBe("big.jpg");
  });
  test("one the browser cannot read goes as it is, and says so", async () => {
    const f = new File(["x"], "a.tiff", { type: "image/tiff" });
    const r = await preparePicture(f, { ...painter(1, 1), decode: async () => { throw new Error("no"); } });
    expect(r).toEqual({ file: f, thumb: null, note: UNREADABLE });
  });
  test("each file is its own message with its own caption; one that is too big is left out", () => {
    const p = (key: string, o: Partial<Picked> = {}): Picked => ({ key, name: key, picture: false, file: new File(["x"], key), thumb: null, note: null, problem: null, url: null, caption: "", ...o });
    expect(outgoing([p("a", { caption: " look " }), p("b", { problem: "This file is 14 MB." }), p("c")]).map((o) => [o.text, o.file!.file.name])).toEqual([["look", "a"], ["", "c"]]);
  });
  test("the bubble keeps its height before the picture is there, whatever its shape", () => {
    expect(pictureBox({ width: 400, height: 200 })).toEqual({ width: 300, aspectRatio: "2" });
    expect(pictureBox({ width: 1290, height: 2796 }).aspectRatio).toBe(String(1290 / 2796)); // a phone's whole screen is not cropped
    expect(pictureBox({ width: 10, height: 9000 }).aspectRatio).toBe("0.45");
    expect(pictureBox({ width: 0, height: 0 })).toEqual(pictureBox(null));
    expect(pictureBox(null).width).toBe(300);
  });
});

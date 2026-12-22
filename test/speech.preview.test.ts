import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewGet, previewKey, previewPut } from "../src/speech/speech.preview.ts";

// T-915 G2: the preview cache on disk, in a temp dir.

const dir = () => join(mkdtempSync(join(tmpdir(), "cm-preview-")), "previews");
const bytes = (n: number) => new Uint8Array(n).fill(7);

describe("previewKey", () => {
  test("is a sha256 hex of the four parts and carries no part of them", () => {
    const k = previewKey("openai", "model-x", "troy", "Hello there.");
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).not.toContain("troy");
    expect(previewKey("openai", "model-x", "troy", "Hello there!")).not.toBe(k);
    expect(previewKey("openai", "model-x", "troy", "Hello there.")).toBe(k);
  });
});

describe("previewGet and previewPut", () => {
  test("a miss is null; a put is then a hit with the same bytes and extension", async () => {
    const d = dir();
    expect(await previewGet("k1", d)).toBeNull();
    await previewPut("k1", new Uint8Array([1, 2, 3]), "wav", d);
    expect(await previewGet("k1", d)).toEqual({ bytes: new Uint8Array([1, 2, 3]), ext: "wav" });
    expect(readdirSync(d)).toEqual(["k1.wav"]); // no temp file left
  });

  test("past the file cap the oldest go first; a hit counts as use", async () => {
    const d = dir();
    const caps = { files: 3, bytes: 1e9 };
    for (const [i, k] of ["a", "b", "c"].entries()) {
      await previewPut(k, bytes(1), "mp3", d, caps);
      const t = new Date(1_000_000 + i * 1000);
      utimesSync(join(d, `${k}.mp3`), t, t);
    }
    await previewGet("a", d); // a is now the newest
    await previewPut("d", bytes(1), "mp3", d, caps);
    expect(readdirSync(d).sort()).toEqual(["a.mp3", "c.mp3", "d.mp3"]);
  });

  test("past the byte cap the oldest go until it fits", async () => {
    const d = dir();
    const caps = { files: 100, bytes: 10 };
    for (const [i, k] of ["a", "b"].entries()) {
      await previewPut(k, bytes(5), "mp3", d, caps);
      const t = new Date(1_000_000 + i * 1000);
      utimesSync(join(d, `${k}.mp3`), t, t);
    }
    await previewPut("c", bytes(5), "wav", d, caps);
    expect(readdirSync(d).sort()).toEqual(["b.mp3", "c.wav"]);
  });
});

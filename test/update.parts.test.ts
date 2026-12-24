import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, zstdCompressSync } from "node:zlib";
import { buildParts } from "../scripts/build.parts.ts";
import { baseIndex, cut, dataStart, JOIN_GAP, MAX_INDEX, MAX_PIECE, MAX_RAW, MIN_PIECE, pieceHash, plan, readIndex, writeParts } from "../src/update/parts.format.ts";
import { createProgress } from "../src/update/update.progress.ts";
import { assetName, downloadVerified, installRelease, type ReleaseSource } from "../src/update/update.service.ts";
import { posixOnly } from "./test.platform.ts";

process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // test-only: lets the fake release server on loopback http be used
const REPO = "test-owner/claude-manager"; // test-only
const TAG = "v99.0.0"; // test-only
const ASSET = "claude-manager-linux-x64";

const sha = (b: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

/** Repeatable bytes that zstd cannot shrink, so lengths in the parts file stay close to the raw ones. */
function noise(length: number, seed: number) {
  const out = Buffer.alloc(length);
  for (let i = 0, s = seed; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

const NEW = noise(1_500_000, 1);
/** An installed copy: a few places differ, and a "signature" of its own at the end, so it never equals a release file. */
const OLD = Buffer.concat([NEW, noise(9_000, 3)]);
for (const at of [1_000, 400_000, 900_000]) OLD.set(noise(100, 4), at);
const PARTS = writeParts(NEW);

type Answer = (start: number, end: number, file: Buffer<ArrayBuffer>) => Response | Promise<Response>;
const honest: Answer = (start, end, file) => {
  const last = Math.min(end, file.length - 1);
  return new Response(file.subarray(start, last + 1), { status: 206, headers: { "content-range": `bytes ${start}-${last}/${file.length}` } });
};

let files: Record<string, Buffer<ArrayBuffer> | string> = {};
let answer: Answer = honest;
let requests: { name: string; range: string | null }[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const name = new URL(req.url).pathname.split("/").pop()!;
    const range = req.headers.get("range");
    requests.push({ name, range });
    const file = files[name];
    if (file === undefined) return new Response("not found", { status: 404 });
    if (!range) return new Response(file);
    const [start, end] = range.slice("bytes=".length).split("-").map(Number) as [number, number];
    return answer(start, end, Buffer.from(file));
  },
});
afterAll(() => server.stop(true));
const base = `http://127.0.0.1:${server.port}`;
const src: ReleaseSource = { repo: REPO, api: base, download: base };

function publish(full: Buffer, parts: Buffer | undefined, asset = ASSET) {
  files = { [asset]: Buffer.from(full), SHA256SUMS: `${sha(full)}  ${asset}\n${parts ? `${sha(parts)}  ${asset}.parts\n` : ""}`, ...(parts ? { [`${asset}.parts`]: Buffer.from(parts) } : {}) };
}
const fetchedFull = (asset = ASSET) => requests.some((r) => r.name === asset);

let dir: string;
let target: string;
let out: string;
let log: ReturnType<typeof spyOn>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-parts-test-"));
  target = join(dir, "claude-manager");
  out = join(dir, "new");
  writeFileSync(target, OLD, { mode: 0o755 });
  answer = honest;
  requests = [];
  log = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

describe("cutting", () => {
  test("the same places on every run: the rule belongs to the CMPARTS1 magic", () => {
    const ends = cut(NEW);
    expect(cut(Buffer.from(NEW))).toEqual(ends);
    expect([ends.length, sha(ends.join(",")).slice(0, 16)]).toEqual([40, "4ca1d6eb48c224b4"]); // another result needs another magic
    ends.reduce((start, end, i) => {
      expect(end - start).toBeLessThanOrEqual(MAX_PIECE);
      if (i < ends.length - 1) expect(end - start).toBeGreaterThanOrEqual(MIN_PIECE);
      return end;
    }, 0);
  });

  test("bytes inserted in front shift the content, and the later pieces are still found", () => {
    const have = baseIndex(Buffer.concat([noise(5_000, 9), NEW]));
    const found = [...baseIndex(NEW).keys()].filter((h) => have.has(h));
    expect(found.length).toBeGreaterThan(cut(NEW).length - 4);
  });

  test("empty and tiny inputs", async () => {
    expect(cut(Buffer.alloc(0))).toEqual([]);
    expect(cut(Buffer.from("ab"))).toEqual([2]);
    for (const full of [Buffer.alloc(0), Buffer.from("ab")]) {
      publish(full, writeParts(full));
      requests = [];
      await downloadVerified(TAG, ASSET, out, src, undefined, target);
      expect(readFileSync(out)).toEqual(full);
      expect(fetchedFull()).toBe(false);
    }
  });
});

describe("plan", () => {
  test("joins wanted ranges closer than 64 KB and keeps farther ones apart", () => {
    const piece = (hash: string, packed: number) => ({ hash, raw: 10, packed });
    const index = { total: 50, pieces: [piece("a", 100), piece("b", JOIN_GAP - 1), piece("c", 100), piece("d", JOIN_GAP), piece("e", 100)] };
    const { ranges } = plan(index, new Map([["b", { at: 0, length: 10 }], ["d", { at: 10, length: 10 }]]), 0);
    expect(ranges.map((r) => [r.start, r.end])).toEqual([[0, JOIN_GAP + 198], [2 * JOIN_GAP + 199, 2 * JOIN_GAP + 298]]);
  });
});

/** A parts file with chosen numbers in its table, honest about nothing else. */
function craft(pieces: { raw: number; packed: number; hash?: string; data?: Buffer }[], total: number, count = pieces.length): Buffer {
  const table = Buffer.alloc(44 + pieces.length * 24);
  table.writeUInt32LE(count, 0);
  table.writeBigUInt64LE(BigInt(total), 4);
  pieces.forEach((p, i) => {
    table.write(p.hash ?? "0".repeat(32), 44 + i * 24, "hex");
    table.writeUInt32LE(p.raw, 44 + i * 24 + 16);
    table.writeUInt32LE(p.packed, 44 + i * 24 + 20);
  });
  const index = zstdCompressSync(table, { params: { [constants.ZSTD_c_compressionLevel]: 1 } });
  const header = Buffer.alloc(16);
  header.write("CMPARTS1", 0, "latin1");
  header.writeUInt32LE(index.length, 8);
  return Buffer.concat([header, index, ...pieces.map((p) => p.data ?? Buffer.alloc(0))]);
}

describe("impossible numbers are refused", () => {
  test("header", () => {
    expect(() => dataStart(Buffer.from("CMPARTS2\x01\0\0\0\0\0\0\0", "latin1"))).toThrow("unknown parts format");
    const header = Buffer.from(PARTS.subarray(0, 16));
    header.writeUInt32LE(MAX_INDEX + 1, 8);
    expect(() => dataStart(header)).toThrow("impossible parts header");
  });

  test("count, lengths, total and sum", () => {
    const one = [{ raw: 10, packed: 10 }];
    expect(() => readIndex(craft(one, 10, 2 ** 31))).toThrow("impossible parts index");
    expect(() => readIndex(craft(one, MAX_RAW + 1))).toThrow("impossible parts index");
    expect(() => readIndex(craft([{ raw: MAX_PIECE + 1, packed: 10 }], MAX_PIECE + 1))).toThrow("impossible piece length");
    expect(() => readIndex(craft([{ raw: 10, packed: 0 }], 10))).toThrow("impossible piece length");
    expect(() => readIndex(craft(one, 11))).toThrow("do not add up");
    expect(() => readIndex(craft(Array.from({ length: 60_000 }, () => one[0]!), 600_000))).toThrow(); // the table itself is over the limit
  });
});

describe("downloading only the changes", () => {
  test("a re-signed installed file is reused and only a little is fetched", async () => {
    publish(NEW, PARTS);
    let text = "";
    await downloadVerified(TAG, ASSET, out, src, createProgress({ write: (s) => (text += s) }, false), target);
    expect(readFileSync(out)).toEqual(NEW);
    expect(fetchedFull()).toBe(false);
    expect(text).toMatch(/Downloading the changes \(0\.\d MB of 1\.4 MB\)/);
    expect(log).not.toHaveBeenCalled();
  });

  test("the Windows asset has its .parts under the .exe name", async () => {
    const asset = assetName("win32", "x64");
    publish(NEW, PARTS, asset);
    await downloadVerified(TAG, asset, out, src, undefined, target);
    expect(readFileSync(out)).toEqual(NEW);
    expect(requests.map((r) => r.name)).toContain("claude-manager-windows-x64.exe.parts");
    expect(fetchedFull(asset)).toBe(false);
  });

  test("at most 4 range requests at once", async () => {
    const big = noise(3_000_000, 11);
    const installed = Buffer.from(big);
    for (let at = 50_000; at < big.length; at += 200_000) installed.set(noise(10, 12), at);
    writeFileSync(target, installed);
    publish(big, writeParts(big));
    let open = 0;
    let most = 0;
    answer = async (start, end, file) => {
      most = Math.max(most, ++open);
      await Bun.sleep(20);
      open--;
      return honest(start, end, file);
    };
    await downloadVerified(TAG, ASSET, out, src, undefined, target);
    expect(readFileSync(out)).toEqual(big);
    expect(requests.filter((r) => r.range).length).toBeGreaterThan(8);
    expect(most).toBe(4);
  });

  test("an index longer than the first request is completed by a second one", async () => {
    const pieces = Array.from({ length: 18_000 }, (_, i) => {
      const raw = noise(9, i + 1);
      const data = zstdCompressSync(raw);
      return { raw: raw.length, packed: data.length, hash: pieceHash(raw), data, plain: raw };
    });
    const full = Buffer.concat(pieces.map((p) => p.plain));
    const parts = craft(pieces, full.length);
    expect(dataStart(parts)).toBeGreaterThan(256 * 1024);
    publish(full, parts);
    await downloadVerified(TAG, ASSET, out, src, undefined, target);
    expect(readFileSync(out)).toEqual(full);
    expect(fetchedFull()).toBe(false);
  });

  test("a release without .parts, or no installed file given, takes the full download without a word", async () => {
    publish(NEW, undefined);
    await downloadVerified(TAG, ASSET, out, src, undefined, target);
    publish(NEW, PARTS);
    await downloadVerified(TAG, ASSET, out, src);
    expect(readFileSync(out)).toEqual(NEW);
    expect(requests.some((r) => r.range)).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });
});

/** PARTS with one byte of the first piece the installed file lacks flipped. */
function corrupted(): Buffer {
  const { ranges } = plan(readIndex(PARTS), baseIndex(OLD), dataStart(PARTS));
  const bad = Buffer.from(PARTS);
  bad[ranges[0]!.start + 50]! ^= 0xff;
  return bad;
}

const other = Buffer.from(NEW);
other.set(noise(50, 20), 700_000);

const broken: [string, Buffer | undefined, Answer, RegExp][] = [
  ["answers a range with 200 and the whole file", PARTS, (_s, _e, file) => new Response(file), /did not answer the range request \(HTTP 200\)/],
  ["answers with an error", PARTS, () => new Response("no", { status: 500 }), /HTTP 500/],
  ["sends a short body", PARTS, async (s, e, file) => {
    const res = honest(s, e, file) as Response;
    return new Response((await res.bytes()).subarray(1), res);
  }, /short range/],
  ["sends a long body", PARTS, async (s, e, file) => {
    const res = honest(s, e, file) as Response;
    return new Response(Buffer.concat([await res.bytes(), Buffer.alloc(1)]), res);
  }, /more than the range/],
  ["sends a wrong Content-Range", PARTS, (s, e, file) => honest(s + 1, e, file), /did not answer the range request/],
  ["has an unknown magic", Buffer.concat([Buffer.from("CMPARTS9"), PARTS.subarray(8)]), honest, /unknown parts format/],
  ["has a corrupt piece", corrupted(), honest, /./],
  ["has a garbled index", Buffer.concat([PARTS.subarray(0, 16), noise(PARTS.length - 16, 21)]), honest, /./],
  ["is cut off", PARTS.subarray(0, PARTS.length - 100), honest, /not the size its index says/],
  ["fails on a later range only", PARTS, (s, e, file) => (s === 0 ? honest(s, e, file) : new Response("no", { status: 503 })), /HTTP 503/],
  // Every piece and length is consistent, but it is another file: only SHA256SUMS can tell.
  ["describes other content", writeParts(other), honest, /does not match SHA256SUMS/],
];

describe("anything wrong on the small way ends in the full download", () => {
  for (const [what, parts, how, reason] of broken) {
    test(what, async () => {
      publish(NEW, parts);
      answer = how;
      await downloadVerified(TAG, ASSET, out, src, undefined, target);
      expect(readFileSync(out)).toEqual(NEW);
      expect(requests.filter((r) => r.name === ASSET)).toHaveLength(1);
      const asked = requests.flatMap((r) => r.range ?? []);
      expect(new Set(asked).size).toBe(asked.length); // nothing is asked for twice
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0]![0])).toMatch(reason);
      expect(readFileSync(target)).toEqual(OLD);
      expect(readdirSync(dir).sort()).toEqual(["claude-manager", "new"]);
    });
  }

  test("tampered pieces are never installed when the full download fails too", async () => {
    publish(NEW, writeParts(other));
    delete files[ASSET];
    await expect(installRelease(TAG, target, ASSET, src)).rejects.toThrow("HTTP 404");
    expect(readFileSync(target)).toEqual(OLD);
    expect(existsSync(out)).toBe(false);
    expect(readdirSync(dir)).toEqual(["claude-manager"]);
  });
});

describe("a disk that takes less than asked", () => {
  const real = fs.writeSync as (fd: number, bytes: Uint8Array, offset?: number, length?: number) => number;
  async function withShortWrites(most: number, run: () => Promise<void>) {
    const short = (fd: number, bytes: Uint8Array, offset?: number, length?: number) =>
      most === 0 ? 0 : real(fd, bytes, offset ?? 0, Math.min(length ?? bytes.byteLength, most));
    const spy = spyOn(fs, "writeSync").mockImplementation(short as typeof fs.writeSync);
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
  }

  test("short writes are completed, on the small way and the full one", async () => {
    publish(NEW, PARTS);
    for (const installed of [target, undefined]) {
      await withShortWrites(1000, () => downloadVerified(TAG, ASSET, out, src, undefined, installed));
      expect(readFileSync(out).equals(NEW)).toBe(true);
    }
  });

  test("a write that takes nothing fails instead of passing the checksum", async () => {
    publish(NEW, undefined);
    await withShortWrites(0, async () => {
      await expect(downloadVerified(TAG, ASSET, out, src)).rejects.toThrow("the disk took no more data");
    });
  });
});

posixOnly("#!/bin/sh stand-in releases").test("installRelease rebuilds from the binary it replaces", async () => {
  const release = Buffer.from(`#!/bin/sh\necho 99.0.0\nexit 0\n${noise(300_000, 30).toString("base64")}\n`);
  writeFileSync(target, Buffer.concat([release, Buffer.from("local signature")]), { mode: 0o755 });
  publish(release, writeParts(release));
  await installRelease(TAG, target, ASSET, src);
  expect(readFileSync(target)).toEqual(release);
  expect(fetchedFull()).toBe(false);
});

test("build:parts writes one checked .parts per release binary", async () => {
  const printed = spyOn(console, "log").mockImplementation(() => {});
  try {
    writeFileSync(join(dir, ASSET), NEW);
    writeFileSync(join(dir, `${assetName("win32", "x64")}`), OLD);
    await buildParts(dir);
    await buildParts(dir); // a second run does not make .parts of .parts
    expect(readdirSync(dir).filter((n) => n.endsWith(".parts")).sort()).toEqual([`${ASSET}.parts`, "claude-manager-windows-x64.exe.parts"]);
    expect(readFileSync(join(dir, `${ASSET}.parts`))).toEqual(PARTS);
  } finally {
    printed.mockRestore();
  }
});

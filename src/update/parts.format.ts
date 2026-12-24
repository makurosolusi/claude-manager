import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";

// The `.parts` release asset (docs/plans/small-updates.md): a binary cut into content-defined pieces, so an update only
// fetches the pieces the installed file does not have. Layout, little endian: magic, u32 packed index length, u32 0,
// the zstd index (u32 count, u64 raw total, sha256 of the raw file, then per piece: 16 bytes of its sha256, u32 raw
// length, u32 packed length), then each piece zstd-packed by itself. Pure: no network, no files.

const MAGIC = "CMPARTS1"; // the cut rule belongs to the magic: another rule is another magic
const HEADER_BYTES = 16;
const TABLE_HEAD = 44;
const ENTRY_BYTES = 24;
const HASH_BYTES = 16;

const AVG_PIECE = 32 * 1024;
export const MIN_PIECE = AVG_PIECE / 4;
export const MAX_PIECE = AVG_PIECE * 4;
export const MAX_RAW = 400 * 1024 * 1024;
export const MAX_INDEX = 4 * 1024 * 1024;
const MAX_COUNT = Math.ceil(MAX_RAW / MIN_PIECE);
const MAX_PACKED_PIECE = MAX_PIECE + 1024; // zstd adds a few bytes to data it cannot shrink
const PACK_LEVEL = 19;
/** Wanted byte ranges closer than this are fetched as one request. */
export const JOIN_GAP = 64 * 1024;
/** A joined range never grows past this, so what is held in memory per request stays small. */
export const MAX_RANGE = 2 * 1024 * 1024;

/** 256 fixed pseudo-random words for the gear hash. */
const GEAR = new Uint32Array(256);
for (let i = 0, s = 0x9e3779b9; i < GEAR.length; i++) {
  s = (Math.imul(s ^ (s >>> 15), 0x85ebca6b) + i) | 0;
  s ^= s >>> 13;
  GEAR[i] = s >>> 0;
}
const CUT_MASK = ((AVG_PIECE - 1) << (32 - Math.log2(AVG_PIECE))) >>> 0;

/** End offsets of the content-defined pieces of `bytes`; empty for empty input. */
export function cut(bytes: Uint8Array): number[] {
  const ends: number[] = [];
  let start = 0;
  let h = 0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h << 1) + GEAR[bytes[i]!]!) >>> 0;
    const n = i - start + 1;
    if ((n >= MIN_PIECE && (h & CUT_MASK) === 0) || n >= MAX_PIECE) {
      ends.push(i + 1);
      start = i + 1;
      h = 0;
    }
  }
  if (start < bytes.length) ends.push(bytes.length);
  return ends;
}

/** How a piece is told apart: the first 16 bytes of its sha256, as hex. */
export const pieceHash = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, HASH_BYTES * 2);

const pack = (bytes: Uint8Array): Buffer => zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: PACK_LEVEL } });

/** The `.parts` file of `raw`. */
export function writeParts(raw: Uint8Array) {
  const ends = cut(raw);
  const table = Buffer.alloc(TABLE_HEAD + ends.length * ENTRY_BYTES);
  table.writeUInt32LE(ends.length, 0);
  table.writeBigUInt64LE(BigInt(raw.length), 4);
  new Bun.CryptoHasher("sha256").update(raw).digest().copy(table, 12);
  const pieces: Buffer[] = [];
  let start = 0;
  ends.forEach((end, i) => {
    const piece = raw.subarray(start, end);
    const packed = pack(piece);
    const at = TABLE_HEAD + i * ENTRY_BYTES;
    table.write(pieceHash(piece), at, "hex");
    table.writeUInt32LE(piece.length, at + HASH_BYTES);
    table.writeUInt32LE(packed.length, at + HASH_BYTES + 4);
    pieces.push(packed);
    start = end;
  });
  const index = pack(table);
  const header = Buffer.alloc(HEADER_BYTES);
  header.write(MAGIC, 0, "latin1");
  header.writeUInt32LE(index.length, 8);
  return Buffer.concat([header, index, ...pieces]);
}

/** Where the pieces start (header plus packed index), from the first bytes of a `.parts` file. */
export function dataStart(head: Buffer): number {
  if (head.length < HEADER_BYTES || head.toString("latin1", 0, 8) !== MAGIC) throw new Error("unknown parts format");
  const length = head.readUInt32LE(8);
  if (length === 0 || length > MAX_INDEX || head.readUInt32LE(12) !== 0) throw new Error("impossible parts header");
  return HEADER_BYTES + length;
}

export interface Piece { hash: string; raw: number; packed: number }
export interface PartsIndex { total: number; pieces: Piece[] }

/** The piece table from a header plus packed index; every number is checked before it sizes anything. */
export function readIndex(head: Buffer): PartsIndex {
  const end = dataStart(head);
  if (head.length < end) throw new Error("short parts index");
  const table = zstdDecompressSync(head.subarray(HEADER_BYTES, end), { maxOutputLength: TABLE_HEAD + MAX_COUNT * ENTRY_BYTES });
  if (table.length < TABLE_HEAD) throw new Error("short parts index");
  const count = table.readUInt32LE(0);
  const total = Number(table.readBigUInt64LE(4));
  if (count > MAX_COUNT || total > MAX_RAW || table.length !== TABLE_HEAD + count * ENTRY_BYTES) throw new Error("impossible parts index");
  const pieces: Piece[] = [];
  let sum = 0;
  for (let at = TABLE_HEAD; at < table.length; at += ENTRY_BYTES) {
    const raw = table.readUInt32LE(at + HASH_BYTES);
    const packed = table.readUInt32LE(at + HASH_BYTES + 4);
    if (raw === 0 || raw > MAX_PIECE || packed === 0 || packed > MAX_PACKED_PIECE) throw new Error("impossible piece length in parts index");
    pieces.push({ hash: table.toString("hex", at, at + HASH_BYTES), raw, packed });
    sum += raw;
  }
  if (sum !== total) throw new Error("parts index lengths do not add up");
  return { total, pieces };
}

/** Unpacks one piece and checks it is the one the index names. */
export function openPiece(packed: Uint8Array, piece: Piece): Buffer {
  const raw = zstdDecompressSync(packed, { maxOutputLength: piece.raw });
  if (raw.length !== piece.raw || pieceHash(raw) !== piece.hash) throw new Error("a downloaded piece is corrupt");
  return raw;
}

/** The pieces of `base`, by hash. */
export function baseIndex(base: Uint8Array): Map<string, { at: number; length: number }> {
  const have = new Map<string, { at: number; length: number }>();
  let at = 0;
  for (const end of cut(base)) {
    have.set(pieceHash(base.subarray(at, end)), { at, length: end - at });
    at = end;
  }
  return have;
}

/** One request: bytes `start`..`end` (inclusive) of the `.parts` file; `last` is the last piece read from it. */
export interface Range { start: number; end: number; last: number }
/** Where a piece comes from: offset `at` in the base file, or offset `at` of the `.parts` file inside range `range`. */
export type Slot = { at: number; range?: number };

/** Which pieces the base already has, and which byte ranges to fetch for the rest. */
export function plan(index: PartsIndex, have: ReadonlyMap<string, { at: number; length: number }>, from: number): { slots: Slot[]; ranges: Range[] } {
  const slots: Slot[] = [];
  const ranges: Range[] = [];
  let at = from;
  index.pieces.forEach((piece, i) => {
    const here = have.get(piece.hash);
    if (here && here.length === piece.raw) slots.push({ at: here.at });
    else {
      const end = at + piece.packed - 1;
      const open = ranges.at(-1);
      if (open && at - open.end - 1 < JOIN_GAP && end - open.start < MAX_RANGE) Object.assign(open, { end, last: i });
      else ranges.push({ start: at, end, last: i });
      slots.push({ at, range: ranges.length - 1 });
    }
    at += piece.packed;
  });
  return { slots, ranges };
}

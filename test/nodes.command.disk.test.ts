import { expect, test } from "bun:test";
import { freeDiskBytes } from "../src/nodes/nodes.command.ts";

test("freeDiskBytes is available blocks times block size", () => {
  expect(freeDiskBytes("/x", () => ({ bavail: 250, bsize: 4096 }))).toBe(1_024_000);
});

test("freeDiskBytes is null when the filesystem cannot be read", () => {
  expect(freeDiskBytes("/x", () => { throw new Error("ENOENT"); })).toBeNull();
});

test("freeDiskBytes reads a real directory", () => {
  expect(freeDiskBytes(process.cwd())).toBeGreaterThan(0);
});

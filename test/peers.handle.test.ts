import { expect, test } from "bun:test";
import { formatAddress, labelTail, parseAddress, resolveAddress, stableId, uniqueAddress } from "../src/peers/peers.handle.ts";
import type { Candidate } from "../src/peers/peers.types.ts";

const c = (deviceId: string, deviceName: string, label: string): Candidate => ({ deviceId, deviceName, label });
const a = c("7K3QAAAAAAAAAAAA", "air-malik", "air-malik · claude-smart-model");
const b = c("9ZZZBBBBBBBBBBBB", "Air Malik", "Air Malik · claude-smart-model");
const d = c("5MMMCCCCCCCCCCCC", "office", "office · shop 2");

test("an address is made from the device name and the label tail", () => {
  expect(formatAddress("air-malik", a.label)).toBe("air-malik:claude-smart-model");
  expect(formatAddress("office", d.label)).toBe("office:shop-2");
  expect(labelTail("no separator")).toBe("no separator");
  expect(stableId("7K3Q", a.label)).toBe("7K3Q/claude-smart-model");
});

test("parseAddress reads device, project and tag; junk gives null", () => {
  expect(parseAddress("air-malik:claude-smart-model")).toEqual({ device: "air-malik", project: "claude-smart-model" });
  expect(parseAddress(" office:shop-2#7k3q ")).toEqual({ device: "office", project: "shop-2", tag: "7K3Q" });
  expect(parseAddress("nocolon")).toBeNull();
  expect(parseAddress(":x")).toBeNull();
  expect(parseAddress("x:")).toBeNull();
});

test("resolve finds one manager, case-insensitively, and reports none", () => {
  expect(resolveAddress("OFFICE:shop-2", [a, d])).toEqual({ ok: true, match: d });
  expect(resolveAddress("office:nope", [a, d])).toEqual({ ok: false, reason: "none", candidates: [] });
  expect(resolveAddress("garbage", [a, d]).ok).toBe(false);
});

test("a name clash is ambiguous until the #TAG picks a device", () => {
  const r = resolveAddress("air-malik:claude-smart-model", [a, b, d]);
  expect(r).toEqual({ ok: false, reason: "ambiguous", candidates: [a, b] });
  expect(resolveAddress("air-malik:claude-smart-model#7K3Q", [a, b, d])).toEqual({ ok: true, match: a });
  expect(resolveAddress("air-malik:claude-smart-model#9ZZZ", [a, b, d])).toEqual({ ok: true, match: b });
  expect(resolveAddress("air-malik:claude-smart-model#0000", [a, b, d]).ok).toBe(false);
});

test("uniqueAddress adds the tag only on a clash, and it resolves back", () => {
  expect(uniqueAddress(d, [a, b, d])).toBe("office:shop-2");
  const ua = uniqueAddress(a, [a, b, d]);
  expect(ua).toBe("air-malik:claude-smart-model#7K3Q");
  expect(resolveAddress(ua, [a, b, d])).toEqual({ ok: true, match: a });
});

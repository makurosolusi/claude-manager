import { expect, test } from "bun:test";
import { formatAddress, formatCallAddress, labelTail, parseAddress, parseCallAddress, resolveAddress, shortAddress, stableId, uniqueAddress } from "../src/peers/peers.handle.ts";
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

test("call addresses: all three forms parse, parts are lowercased and dots become dashes", () => {
  expect(parseCallAddress("kambing")).toEqual({ name: "kambing" });
  expect(parseCallAddress("Kambing@Nguirim")).toEqual({ name: "kambing", project: "nguirim" });
  expect(parseCallAddress("kambing@nguirim.air-malik")).toEqual({ name: "kambing", project: "nguirim", device: "air-malik" });
  expect(parseCallAddress("kambing@my.proj.Air.Malik")).toEqual({ name: "kambing", project: "my", device: "proj-air-malik" });
  expect(formatCallAddress("Kambing", "claude.manager", "Air.Malik")).toBe("kambing@claude-manager.air-malik");
});

test("call addresses: the old device:project form and junk are not call addresses", () => {
  expect(parseCallAddress("air-malik:claude-smart-model")).toBeNull();
  expect(parseCallAddress("a b")).toBeNull();
  expect(parseCallAddress("@x")).toBeNull();
  expect(parseAddress("air-malik:claude-smart-model")).not.toBeNull();
});

test("shortAddress shrinks with distance: same project, same device, another device", () => {
  const full = { name: "kambing", project: "nguirim", device: "air-malik" };
  expect(shortAddress(full, { project: "nguirim", device: "Air Malik" })).toBe("kambing");
  expect(shortAddress(full, { project: "other", device: "air-malik" })).toBe("kambing@nguirim");
  expect(shortAddress(full, { device: "air-malik" })).toBe("kambing@nguirim");
  expect(shortAddress(full, { project: "nguirim", device: "office" })).toBe("kambing@nguirim.air-malik");
  expect(shortAddress(full)).toBe("kambing@nguirim.air-malik");
});

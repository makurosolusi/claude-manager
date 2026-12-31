import { expect, test } from "bun:test";
import { nodePathOf, statusOf } from "../src/web/lib/nodes.client.ts";
import { diskText, seenText } from "../src/web/lib/nodes.text.ts";

const row = { online: true, mismatch: false };

test("statusOf: online, offline and mismatch, with live data winning over the stored row", () => {
  expect(statusOf(row)).toEqual({ text: "Online", tone: "success" });
  expect(statusOf({ online: false, mismatch: false })).toEqual({ text: "Offline", tone: "neutral" });
  expect(statusOf({ online: true, mismatch: true })).toEqual({ text: "Protocol mismatch", tone: "danger" });
  expect(statusOf(row, { online: false, mismatch: false }).text).toBe("Offline");
  expect(statusOf({ online: false, mismatch: false }, { online: true, mismatch: false }).text).toBe("Online");
  expect(statusOf(row, { online: true, mismatch: true }).tone).toBe("danger");
  expect(statusOf(row, null).text).toBe("Online");
});

test("diskText says so in words when the free disk is unknown", () => {
  expect(diskText(null)).toBe("Not reported");
  expect(diskText(undefined)).toBe("Not reported");
  expect(diskText(0)).not.toBe("Not reported");
  expect(diskText(5 * 1024 ** 3)).toMatch(/5/);
});

test("seenText says never for a node not seen yet and a relative age otherwise", () => {
  expect(seenText(null, 1_000)).toBe("never");
  expect(seenText(1_000_000 - 5 * 60_000, 1_000_000)).toBe("5m ago");
});

test("nodePathOf encodes the node name", () => {
  expect(nodePathOf("a b", "/ack")).toBe("/api/nodes/a%20b/ack");
});

test("signInView: null is Unknown, never Not signed in", async () => {
  const { signInView } = await import("../src/web/lib/nodes.text.ts");
  expect(signInView(null)).toEqual({ text: "Unknown", tone: "neutral" });
  expect(signInView(undefined).text).toBe("Unknown");
  expect(signInView(true).text).toBe("Signed in");
  expect(signInView(false).text).toBe("Not signed in");
});

test("useNodeRead is exported with loadedTick so cards wait for the list they belong to", async () => {
  const src = await Bun.file(new URL("../src/web/lib/nodes.client.ts", import.meta.url)).text();
  expect(src).toContain("loadedTick: tick");
});

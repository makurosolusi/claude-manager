import { afterEach, expect, test } from "bun:test";
import { CDP_MAX_DIALOG_CHARS, CDP_MAX_MESSAGE_BYTES, type CdpDialog, watchCdp } from "../src/server/browser.cdp.ts";
import { type FakeCdp, startFakeCdp } from "./browser/fake.cdp.ts";

// The CDP watcher against a fake browser endpoint: popups with an opener, page targets only, dialogs, caps, close.

let cdp: FakeCdp;
const stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
  cdp?.stop();
});

type Seen = { popups: [string, string][]; dialogs: CdpDialog[]; closed: number; errors: Error[] };
function watch(initial: Parameters<typeof startFakeCdp>[0] = [], url?: string) {
  cdp = startFakeCdp(initial);
  const seen: Seen = { popups: [], dialogs: [], closed: 0, errors: [] };
  const w = watchCdp("b-1", url ?? cdp.url, {
    popup: (t, o) => seen.popups.push([t, o]),
    dialog: (d) => seen.dialogs.push(d),
    dialogClosed: () => void seen.closed++,
    error: (e) => seen.errors.push(e),
  });
  stops.push(() => w.close());
  return { seen, w };
}
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await Bun.sleep(10); expect(f()).toBe(true); };
const attached = () => cdp.received.filter((m) => m.method === "Page.enable").length;

test("a page with an opener is a popup; existing pages are only attached", async () => {
  const { seen } = watch([{ targetId: "OLD", type: "page", openerId: "ANCIENT" }, { targetId: "P0", type: "page" }]);
  await until(() => attached() === 2);
  cdp.createTarget({ targetId: "POP", type: "page", openerId: "P0" });
  await until(() => seen.popups.length === 1);
  expect(seen.popups).toEqual([["POP", "P0"]]);
});

test("a page without an opener, and non-page targets, are ignored", async () => {
  const { seen } = watch();
  await until(() => cdp.received.some((m) => m.method === "Target.setDiscoverTargets"));
  cdp.createTarget({ targetId: "NEW", type: "page" });
  cdp.createTarget({ targetId: "SW", type: "service_worker", openerId: "P0" });
  cdp.createTarget({ targetId: "IF", type: "iframe", openerId: "P0" });
  cdp.createTarget({ targetId: "LAST", type: "page", openerId: "P0" });
  await until(() => seen.popups.length === 1);
  expect(seen.popups).toEqual([["LAST", "P0"]]);
  expect(cdp.received.filter((m) => m.method === "Target.attachToTarget").map((m) => m.params.targetId)).toEqual(["NEW", "LAST"]);
});

test("dialog opening and closing on an attached page are reported", async () => {
  const { seen } = watch([{ targetId: "P0", type: "page" }]);
  await until(() => attached() === 1);
  cdp.dialogOpen("P0", { type: "confirm", message: "sure?" });
  cdp.dialogOpen("P0", { type: "prompt", message: "name?", defaultPrompt: "def" });
  cdp.dialogOpen("P0", { type: "weird", message: "x" });
  cdp.dialogClose("P0");
  await until(() => seen.closed === 1);
  expect(seen.dialogs).toEqual([{ kind: "confirm", message: "sure?" }, { kind: "prompt", message: "name?", defaultPrompt: "def" }]);
});

test("a long dialog message is cut", async () => {
  const { seen } = watch([{ targetId: "P0", type: "page" }]);
  await until(() => attached() === 1);
  cdp.dialogOpen("P0", { type: "alert", message: "x".repeat(CDP_MAX_DIALOG_CHARS + 500) });
  await until(() => seen.dialogs.length === 1);
  expect(seen.dialogs[0]!.message.length).toBe(CDP_MAX_DIALOG_CHARS);
});

test("close stops the watch: the socket goes and nothing more is reported", async () => {
  const { seen, w } = watch([{ targetId: "P0", type: "page" }]);
  await until(() => attached() === 1);
  w.close();
  await until(() => cdp.clients() === 0);
  expect(seen.errors).toEqual([]);
});

test("a non-local address is refused with an error that does not hold the address", async () => {
  const { seen } = watch([], "ws://example.com:9222/devtools/browser/SECRET");
  await until(() => seen.errors.length === 1);
  expect(seen.errors[0]!.message).toContain("b-1");
  expect(seen.errors[0]!.message).not.toContain("SECRET");
  expect(cdp.clients()).toBe(0);
});

test("an oversized or non-JSON message ends the watch with one error", async () => {
  const big = watch();
  await until(() => cdp.clients() === 1);
  cdp.sendRaw("x".repeat(CDP_MAX_MESSAGE_BYTES + 1));
  await until(() => big.seen.errors.length === 1);
  expect(big.seen.errors[0]!.message).toContain("size cap");
  cdp.stop();
  const bad = watch();
  await until(() => cdp.clients() === 1);
  cdp.sendRaw("not json");
  await until(() => bad.seen.errors.length === 1);
  expect(bad.seen.errors[0]!.message).toContain("not JSON");
});

test("the browser going away is one error", async () => {
  const { seen } = watch();
  await until(() => cdp.clients() === 1);
  cdp.stop();
  await until(() => seen.errors.length >= 1);
  expect(seen.errors).toHaveLength(1);
});

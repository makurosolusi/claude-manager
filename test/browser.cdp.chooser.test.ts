import { afterEach, expect, test } from "bun:test";
import { type CdpChooser, watchCdp } from "../src/server/browser.cdp.ts";
import { type FakeCdp, startFakeCdp } from "./browser/fake.cdp.ts";

// The CDP watcher's file choosers against the fake browser: interception armed on every page (with the DOM agent),
// fileChooserOpened reported, setFiles asks for the document and then sets the files on the backend node, Chrome's
// error comes back, and a main-frame navigation (not a subframe one) is reported.

let cdp: FakeCdp;
const stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
  cdp?.stop();
});

function watch() {
  cdp = startFakeCdp([{ targetId: "P0", type: "page" }]);
  const seen = { choosers: [] as CdpChooser[], navigated: [] as string[], errors: [] as Error[] };
  const w = watchCdp("b-1", cdp.url, {
    popup: () => {},
    dialog: () => {},
    dialogClosed: () => {},
    chooser: (c) => void seen.choosers.push(c),
    navigated: (s) => void seen.navigated.push(s),
    error: (e) => void seen.errors.push(e),
  });
  stops.push(() => w.close());
  return { seen, w };
}
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await Bun.sleep(10); expect(f()).toBe(true); };
const sent = (method: string) => cdp.received.filter((m) => m.method === method);

test("each attached page gets the DOM agent and chooser interception; a chooser is reported with its mode", async () => {
  const { seen } = watch();
  await until(() => sent("Page.setInterceptFileChooserDialog").length === 1);
  expect(sent("Page.setInterceptFileChooserDialog")[0]).toEqual({ method: "Page.setInterceptFileChooserDialog", params: { enabled: true }, sessionId: "S-P0" });
  expect(sent("DOM.enable").map((m) => m.sessionId)).toEqual(["S-P0"]);
  cdp.chooserOpen("P0", 7, "selectSingle");
  cdp.chooserOpen("P0", 8, "selectMultiple");
  await until(() => seen.choosers.length === 2);
  expect(seen.choosers).toEqual([{ session: "S-P0", backendNodeId: 7, multiple: false }, { session: "S-P0", backendNodeId: 8, multiple: true }]);
});

test("setFiles asks for the document, then sets the files on the backend node; Chrome's error is thrown", async () => {
  const { w } = watch();
  await until(() => sent("DOM.enable").length === 1);
  await w.setFiles!("S-P0", 7, ["/tmp/a.txt", "/tmp/b.txt"]);
  const order = cdp.received.map((m) => m.method).filter((m) => m.startsWith("DOM."));
  expect(order).toEqual(["DOM.enable", "DOM.getDocument", "DOM.setFileInputFiles"]);
  expect(sent("DOM.setFileInputFiles")[0]).toEqual({ method: "DOM.setFileInputFiles", params: { files: ["/tmp/a.txt", "/tmp/b.txt"], backendNodeId: 7 }, sessionId: "S-P0" });
  cdp.failSetFiles("No node found for given backend id");
  await expect(w.setFiles!("S-P0", 7, ["/tmp/a.txt"])).rejects.toThrow("DOM.setFileInputFiles in b-1: No node found for given backend id");
  w.close();
  await expect(w.setFiles!("S-P0", 7, ["/tmp/a.txt"])).rejects.toThrow("stopped");
});

test("a main-frame navigation is reported, a subframe one is not", async () => {
  const { seen } = watch();
  await until(() => sent("DOM.enable").length === 1);
  cdp.navigate("P0", "PARENT");
  cdp.navigate("P0");
  await until(() => seen.navigated.length === 1);
  await Bun.sleep(30);
  expect(seen.navigated).toEqual(["S-P0"]);
  // A closed page is reported the same way (its chooser cannot be answered: "No node found" otherwise).
  cdp.destroyTarget("P0");
  cdp.destroyTarget("NEVER-ATTACHED");
  await until(() => seen.navigated.length === 2);
  await Bun.sleep(30);
  expect(seen.navigated).toEqual(["S-P0", "S-P0"]);
  expect(seen.errors).toEqual([]);
});

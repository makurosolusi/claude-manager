import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostCall } from "../src/host/host.client.ts";
import { GLOBAL_FEED, Subscribers } from "../src/host/host.dispatch.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { HOST_VERBS, SHUTDOWN_SAFE_VERBS, type HostEvent } from "../src/host/host.types.ts";
import { NEEDS_VERBS, type NeedsVerbs, type OwnerQuestion } from "../src/needs/needs.types.ts";
import { sockIn } from "./test.platform.ts";

const dir = mkdtempSync(join(tmpdir(), "needs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Fails to compile when a verb of the interface is missing from the list the host registers.
const complete: Exclude<keyof NeedsVerbs, (typeof NEEDS_VERBS)[number]> extends never ? true : false = true;

test("every needs verb is a host verb once, and only the reads run during a shutdown", () => {
  expect(complete).toBe(true);
  for (const v of NEEDS_VERBS) expect(HOST_VERBS.filter((x) => x === v)).toEqual([v]);
  expect(NEEDS_VERBS.filter((v) => SHUTDOWN_SAFE_VERBS.has(v))).toEqual(["needs.list", "questions.list"]);
});

test("a work event reaches exactly the subscribers another broadcast reaches, with ids only; a question only its manager's", () => {
  const subs = new Subscribers();
  const got: { to: string; e: HostEvent }[] = [];
  for (const to of ["m1", "m2", GLOBAL_FEED]) subs.add(to, (e) => void got.push({ to, e }));
  subs.add("gone", (e) => void got.push({ to: "gone", e }))();
  const reach = (e: HostEvent) => {
    got.length = 0;
    subs.emit(e);
    return got.map((g) => g.to);
  };
  const other = reach({ type: "peerDirectory", id: "d1" });
  expect(other).toEqual(["m1", "m2", GLOBAL_FEED]);
  expect(reach({ type: "work", id: "w1", managerIds: ["m1"] })).toEqual(other);
  for (const g of got) expect(g.e).toEqual({ type: "work", id: "w1", managerIds: ["m1"] });
  expect(reach({ type: "question", managerId: "m1", question: {} as OwnerQuestion })).toEqual(["m1"]);
});

test("a needs verb the host has no handler for is a plain 501, and the host keeps serving", async () => {
  const path = sockIn(dir, "h.sock");
  const host = serveHost({ path, handlers: { busy: () => ({ chats: [] }) }, log: () => undefined });
  await host.ready;
  try {
    for (const verb of NEEDS_VERBS) {
      await expect(hostCall({ verb, args: {} } as never, { path })).rejects.toMatchObject({ status: 501, message: `verb "${verb}" is not available on this host` });
    }
    expect(await hostCall({ verb: "busy", args: {} }, { path })).toEqual({ chats: [] });
  } finally {
    await host.stop();
  }
});

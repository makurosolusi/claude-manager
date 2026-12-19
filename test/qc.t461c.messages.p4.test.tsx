import { afterEach, describe, expect, test } from "bun:test";
import { readText } from "../src/peers/peers.chat.actions.ts";
import type { ChatMsg } from "../src/peers/peers.chat.types.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { recordMessage } from "../src/peers/peers.db.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { reject } from "../src/peers/peers.review.ts";
import { newId, routeMessage } from "../src/peers/peers.thread.ts";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";

// T-461 batch 3 visual QC of Messages P4. Each test below fails on purpose until the bug is fixed.

const dirs: string[] = [];
afterEach(() => cleanDirs(dirs));

describe("QC T-461c: attachments in a thread at 390 px", () => {
  // Repro: 390x844, Messages > search "Notes attached" > open the thread. The "notes.txt · 1 KiB" <summary> is 306x16 px
  // (text-xs, no padding): a touch target far under 44 px. Image rows are not affected. Expected: max-sm:min-h-11 on the summary.
  test("the text-file toggle (summary) has a 44 px floor under sm", async () => {
    const src = await Bun.file(new URL("../src/web/components/peers.chat.file.tsx", import.meta.url)).text();
    const tag = src.match(/<summary [^>]*>/)?.[0] ?? "";
    expect(tag).not.toBe("");
    expect(tag).toMatch(/max-sm:min-h-11|max-sm:h-11|max-sm:py-/);
  });
});

describe("QC T-461c: what a manager is told in `peers read`", () => {
  // Repro: friend sends 1 message to a thread, owner rejects it, then `peers read <thread>` as a manager prints
  // "(1 message waiting for owner review)". A rejected message is decided, not waiting. Expected: no waiting line (count 0).
  // Cause guess: readThreadAsManager (src/peers/peers.thread.gate.ts:52-60) counts every hidden message as held, rejected/expired too.
  test("a rejected message is not counted as waiting for owner review", async () => {
    const dev = await makeDevice("qc3", "http://127.0.0.1:1", dirs);
    const me = (await ensureIdentity(dev.dir)).deviceId;
    const FRIEND = "7K3QABCDEFGH0000";
    saveContact(dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
    const thread = newId();
    const web = `${me}/web`;
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread, members: [`${FRIEND}/x`, web], text: "hi", from: { handle: `${FRIEND}/x`, name: "x" } };
    recordMessage(dev.db, { id: m.id, thread, from: FRIEND, body: JSON.stringify(m), at: Date.now() });
    routeMessage(dev.db, me, FRIEND, m);
    reject(dev.db, FRIEND, m.id);
    const out = await readText(dev.ctx, dev.db, thread, web);
    expect(out).not.toContain("waiting for owner review");
  });
});

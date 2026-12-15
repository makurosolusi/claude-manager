import { describe, expect, test } from "bun:test";
import { storageTick } from "../src/attachments/attachments.clean.ts";
import { deleteImages } from "../src/attachments/attachments.delete.ts";
import { putBlob } from "../src/attachments/attachments.store.ts";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { thumbFor } from "../src/attachments/attachments.thumbs.ts";
import { biggestImages, storageGroups, storageSummary, type SessionInfo, type SessionLookup } from "../src/attachments/attachments.usage.ts";
import { blob, image, sid, transcript } from "./attachments.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const ROOT_X = "/work/x"; // test-only project folders
const ROOT_Y = "/work/y";
const known = new Map<string, SessionInfo>([[sid(1), { root: ROOT_X, title: "one", managerId: "mgr-1" }], [sid(2), { root: ROOT_X, title: "two" }], [sid(3), { root: ROOT_Y, title: "three" }]]);
const lookup: SessionLookup = (ids) => new Map(ids.filter((i) => known.has(i)).map((i) => [i, known.get(i)!]));

/** Chats 1 and 2 (project x) share a 10-byte-padded image; chat 1 also has a big one; chat 3 (project y) a middle one. */
function setup() {
  const shared = blob(10);
  const big = blob(500);
  const mid = blob(100);
  image(sid(1), "a", shared);
  image(sid(1), "b", big);
  image(sid(2), "c", shared);
  image(sid(3), "d", mid);
  return { shared, big, mid };
}

describe("storage usage", () => {
  test("totals count each file once; trash, orphans, unreferenced and thumbnails apart", async () => {
    const { shared, big, mid } = setup();
    for (const s of [1, 2]) transcript(ctx.claude, sid(s)); // chat 3 is gone: its image turns orphan
    await storageTick(() => {});
    deleteImages([{ uuid: "b", idx: 0 }]);
    const loose = Buffer.from("loose"); // test-only file no row names
    putBlob(sha256Of(loose), loose);
    await thumbFor(shared.sha);
    const s = await storageSummary();
    expect(s.live).toEqual({ files: 2, bytes: shared.bytes.byteLength + mid.bytes.byteLength });
    expect(s.trash).toEqual({ files: 1, bytes: big.bytes.byteLength, batches: 1 });
    expect(s.orphans).toEqual({ files: 1, bytes: mid.bytes.byteLength });
    expect(s.unreferenced).toEqual({ files: 1, bytes: loose.byteLength });
    expect(s.thumbs.files).toBe(1);
    expect(s.disk.files).toBeGreaterThanOrEqual(5);
    expect([s.trashKeepDays, s.orphanKeepDays]).toEqual([30, 7]);
  });

  test("by chat a shared file counts in every chat; by project once", () => {
    const { shared, big, mid } = setup();
    const chats = storageGroups({ by: "chat" }, lookup);
    expect(chats.items.map((g) => [g.key, g.files, g.bytes, g.title])).toEqual([
      [sid(1), 2, shared.bytes.byteLength + big.bytes.byteLength, "one"], [sid(3), 1, mid.bytes.byteLength, "three"], [sid(2), 1, shared.bytes.byteLength, "two"],
    ]);
    expect(chats.items[0]).toMatchObject({ kind: "chat", root: ROOT_X, managerId: "mgr-1" });
    const projects = storageGroups({ by: "project" }, lookup);
    expect(projects.items.map((g) => [g.key, g.title, g.files, g.bytes])).toEqual([[ROOT_X, "x", 2, shared.bytes.byteLength + big.bytes.byteLength], [ROOT_Y, "y", 1, mid.bytes.byteLength]]);
    expect(storageGroups({ by: "chat", project: ROOT_Y }, lookup).items.map((g) => g.key)).toEqual([sid(3)]);
  });

  test("five rows read two at a time come back in three pages, no duplicates or gaps", () => {
    for (let i = 1; i <= 5; i++) image(sid(10 + i), `m${i}`, blob(i % 2 ? 50 : 60)); // ties on bytes break by key
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const p = storageGroups({ by: "chat", limit: 2, ...(cursor ? { cursor } : {}) }, lookup);
      seen.push(...p.items.map((g) => g.key));
      cursor = p.next ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual([sid(12), sid(14), sid(11), sid(13), sid(15)]);
  });

  test("a bad cursor or limit is refused", () => {
    expect(() => storageGroups({ by: "chat", cursor: "nope" }, lookup)).toThrow("cursor");
    expect(() => biggestImages({ limit: 101 }, lookup)).toThrow("limit");
  });

  test("biggest images: largest first, each file once, with how many messages show it and where", () => {
    const { shared, big, mid } = setup();
    const p = biggestImages({}, lookup);
    expect(p.items.map((i) => [i.sha, i.refCount])).toEqual([[big.sha, 1], [mid.sha, 1], [shared.sha, 2]]);
    expect(p.items[0]!.ref).toEqual({ managerId: "mgr-1", uuid: "b", kind: "user", root: ROOT_X, title: "one" });
    expect(biggestImages({ chat: sid(2) }, lookup).items.map((i) => i.sha)).toEqual([shared.sha]);
    expect(biggestImages({ project: ROOT_X }, lookup).items.map((i) => i.sha)).toEqual([big.sha, shared.sha]);
    const first = biggestImages({ limit: 2 }, lookup);
    expect(biggestImages({ limit: 2, cursor: first.next! }, lookup).items.map((i) => i.sha)).toEqual([shared.sha]);
  });
});

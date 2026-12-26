import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CleanPreview, StorageGroup, StorageSummary } from "../src/attachments/storage.types.ts";
import { PreviewBody, previewText } from "../src/web/components/storage.clean.dialog.tsx";
import { GroupRow } from "../src/web/components/storage.lists.tsx";
import { loadSession } from "../src/web/lib/api.write.ts";
import { cleanPreview, cleanResultText, runClean, storageGroups, storageItems } from "../src/web/lib/storage.client.ts";
import { deletedTotals } from "../src/web/lib/storage.totals.ts";

// test-only fixtures
const MB = 1024 * 1024;
const NOW = Date.UTC(2026, 11, 15);
const summary = (over: Partial<StorageSummary> = {}): StorageSummary => ({
  live: { files: 120, bytes: 340 * MB }, trash: { files: 4, bytes: 12 * MB, batches: 2 }, heldByTrashedChats: { files: 0, bytes: 0 }, orphans: { files: 2, bytes: MB }, unreferenced: { files: 1, bytes: MB },
  thumbs: { files: 100, bytes: 2 * MB }, disk: { files: 230, bytes: 356 * MB }, trashKeepDays: 30, orphanKeepDays: 7, ...over,
});
const ROOT = "/work/app";
const SID = "4b0cf840-1111-4222-8333-44445555aaaa";

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
function fakeServer(answer: unknown) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
    sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json(answer);
  }) as unknown as typeof fetch;
  return sent;
}

describe("chat pictures", () => {
  test("Empty deleted images counts only what you deleted: deleted chats keep theirs", () => {
    expect(deletedTotals(summary({ heldByTrashedChats: { files: 1, bytes: 2 * MB } }))).toEqual({ files: 3, bytes: 10 * MB });
  });
  test("a chat row links to the chat with its numbers", () => {
    const g: StorageGroup = { key: SID, kind: "chat", root: ROOT, title: "Fix login", managerId: SID, files: 3, bytes: 3 * MB, lastAt: NOW - 2 * 86_400_000 };
    const html = renderToStaticMarkup(<GroupRow g={g} now={NOW} />);
    expect(html).toContain(`chat=${SID}&amp;reopen=1`);
    expect(html).toContain("3 images · 3.0 MB · newest");
    // No manager runs it: the link names the chat's session, which the Workspace page reopens.
    const past = renderToStaticMarkup(<GroupRow g={{ ...g, key: "past-sid", managerId: undefined }} now={NOW} />);
    expect(past).toContain("chat=past-sid&amp;reopen=1");
  });
});

describe("Delete older than…", () => {
  const preview: CleanPreview = {
    olderThanDays: 30, scope: "all", count: 3, bytes: 4 * MB, more: true, keptReferenced: 5, heldByTrashedChats: { files: 2, bytes: 3 * MB },
    items: [{ sha: "d".repeat(64), bytes: 3 * MB, reason: "deleted", since: NOW, title: "Fix login" }, { sha: "e".repeat(64), bytes: MB, reason: "orphan", since: NOW }],
  };
  test("the preview lists each file with why, the rest as a count, and what a live chat keeps", () => {
    const html = renderToStaticMarkup(<PreviewBody p={preview} />);
    expect(html).toContain("Deletes 3 images, frees 4.0 MB. This can&#x27;t be undone.");
    expect(html).toContain("Fix login · 3.0 MB · you deleted it");
    expect(html).toContain("Image · 1.0 MB · no chat shows it");
    expect(html).toContain("And 1 more.");
    expect(html).toContain("5 images kept: a chat still shows them.");
    expect(html).toContain("2 images (3.0 MB) held by deleted chats; freed when those chats are purged.");
    expect(previewText({ ...preview, count: 0 })).toBe("Nothing to delete with this setting.");
  });
  test("the result line says what was freed and kept", () => {
    expect(cleanResultText({ removed: { files: 3, bytes: 4 * MB }, keptReferenced: 1 })).toBe("Deleted 3 images, freed 4.0 MB. Kept 1 that a chat still shows.");
  });
});

describe("storage client", () => {
  test("lists, preview and clean ask the planned routes", async () => {
    const sent = fakeServer({ items: [], next: null });
    await loadSession();
    await storageGroups({ by: "chat", project: ROOT, cursor: "5:k", limit: 20 });
    await storageItems({ cursor: null, limit: 20 });
    await cleanPreview(30, "all");
    await runClean(0, "trash");
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      `GET /api/storage/groups?by=chat&project=${encodeURIComponent(ROOT)}&cursor=5%3Ak&limit=20`,
      "GET /api/storage/items?limit=20",
      "GET /api/storage/clean?olderThanDays=30&scope=all",
      "POST /api/storage/clean",
    ]);
    expect(sent[3]!.body).toEqual({ olderThanDays: 0, scope: "trash", confirm: true });
  });
});

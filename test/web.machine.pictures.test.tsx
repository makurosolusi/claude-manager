import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { StorageItem, StorageSummary } from "../src/attachments/storage.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { PicturesSection, PictureStrip } from "../src/web/components/machine.pictures.tsx";

// test-only fixtures
const MB = 1024 * 1024;
const SID = "4b0cf840-1111-4222-8333-44445555aaaa";
const summary = (over: Partial<StorageSummary> = {}): StorageSummary => ({
  live: { files: 120, bytes: 340 * MB }, trash: { files: 4, bytes: 12 * MB, batches: 2 }, heldByTrashedChats: { files: 0, bytes: 0 }, orphans: { files: 2, bytes: MB },
  unreferenced: { files: 1, bytes: MB }, thumbs: { files: 100, bytes: 2 * MB }, disk: { files: 230, bytes: 356 * MB }, trashKeepDays: 30, orphanKeepDays: 7, ...over,
});
const shot: StorageItem = { sha: "c".repeat(64), bytes: 6 * MB, mime: "image/png", name: "shot.png", at: 0, refCount: 1, ref: { managerId: SID, uuid: "msg-1", kind: "user", root: "/work/app", title: "Fix login" } };
const noop = () => {};
const section = (s: StorageSummary | null, over: { readOnly?: boolean; privacy?: boolean } = {}) => renderToStaticMarkup(
  <PicturesSection summary={s} readOnly={over.readOnly ?? false} busy={false} now={0} tick={0} onEmptyDeleted={noop} onCleanOlder={noop} privacy={over.privacy ?? false} />);
const strip = (items: StorageItem[], over: { loading?: boolean; error?: string | null; next?: string | null } = {}) => renderToStaticMarkup(
  <PictureStrip items={items} loading={over.loading ?? false} error={over.error ?? null} next={over.next ?? null} onMore={noop} onRetry={noop} />);

afterEach(() => setCurrentLang("en"));

describe("Pictures section", () => {
  test("totals are one sentence and the clean-ups sit under ⋯", () => {
    const html = section(summary());
    expect(html).toContain('id="machine-pictures"');
    expect(html).toContain("120 pictures in chats, 356.0 MB on disk · 4 deleted (12.0 MB), kept 30 days · 3 no chat shows (2.0 MB), removed after 7 days.");
    expect(html).toContain("Delete older than…");
    expect(html).toContain("Empty deleted pictures");
    expect(html).toContain("By project");
    expect(section(summary({ trash: { files: 0, bytes: 0, batches: 0 } }))).not.toContain("Empty deleted pictures");
    const ro = section(summary(), { readOnly: true });
    expect(ro).not.toContain("Delete older than");
    expect(ro).not.toContain("Empty deleted pictures");
  });
  test("files on disk but none in chats: said plainly, with no By project fold or footnote", () => {
    const html = section(summary({ live: { files: 0, bytes: 0 } }));
    expect(html).toContain("No pictures in chats yet · 4 deleted");
    expect(html).not.toContain("0 pictures");
    expect(html).not.toContain("By project");
    expect(html).not.toContain("To delete one picture");
  });
  test("privacy and no pictures say so without a frame; loading keeps the grid's shape", () => {
    const hidden = section(summary(), { privacy: true });
    expect(hidden).toContain("Hidden in privacy mode");
    expect(hidden).not.toContain("By project");
    const none = section(summary({ live: { files: 0, bytes: 0 }, disk: { files: 0, bytes: 0 } }));
    expect(none).toContain("No pictures yet.");
    expect(none).not.toContain("<img");
    expect(section(null)).toContain("Loading pictures…");
  });
  test("a tile shows the thumbnail and size and opens its chat; one no chat shows says so", () => {
    const html = strip([shot, { ...shot, sha: "d".repeat(64), ref: null }], { next: "x" });
    expect(html).toContain(`src="/api/attachments/${shot.sha}?size=thumb"`);
    expect(html).toContain(`href="#/workspace?root=%2Fwork%2Fapp&amp;chat=${SID}&amp;locate=user%3Amsg-1&amp;reopen=1"`);
    expect(html).toContain("Open in chat: Fix login, 6.0 MB");
    expect(html).toContain("No chat shows it");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain("Show more");
  });
  test("a failed list says why and offers Try again", () => {
    const html = strip([], { error: "disk gone" });
    expect(html).toContain("Could not read the pictures: disk gone.");
    expect(html).toContain("Try again");
  });
  test("Indonesian", () => {
    setCurrentLang("id");
    const html = section(summary()) + strip([shot]);
    for (const s of ["Gambar terbesar", "gambar di chat", "Hapus yang lebih lama dari…", "Kosongkan gambar yang dihapus", "Per proyek", "Buka di chat"]) expect(html).toContain(s);
  });
});

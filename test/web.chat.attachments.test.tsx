import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeleteResult } from "../src/attachments/storage.types.ts";
import { ChatAttachments, filesRefresh } from "../src/web/components/chat.attachments.list.tsx";
import { FileRow } from "../src/web/components/files.cells.tsx";
import { addUndoHost, DeleteFlowView, setUndoOffer, UndoDeleteBar, UndoDeleteToast, type ImageDelete } from "../src/web/components/chat.attachments.delete.tsx";
import { raiseRegion } from "../src/web/components/toaster.tsx";
import { imagesChanged, markRestored, resetDeleted, useImagesVersion } from "../src/web/lib/attachments.deleted.ts";
import { pickAll, pickedItems, SelectBar, togglePick } from "../src/web/components/chat.attachments.select.tsx";
import type { AttachmentItem } from "../src/attachments/attachments.types.ts";
import { loadSession } from "../src/web/lib/api.write.ts";
import { DELETE_MAX, deleteConfirmText, deleteImages, restoreImages } from "../src/web/lib/storage.client.ts";

const SHA = "b".repeat(64); // test-only key
const item = (uuid: string, idx = 0): AttachmentItem => ({ key: SHA, mime: "image/png", size: 2048, uuid, idx, kind: "user", by: "loopback", at: Date.UTC(2026, 11, 1) });
const noop = () => {};
const row = (over: Partial<Parameters<typeof FileRow>[0]> = {}) =>
  renderToStaticMarkup(<FileRow it={item("u1", 0)} canWrite selecting={false} picked={false} busy={false} onToggle={noop} onOpen={noop} onDelete={noop} onLocate={noop} {...over} />);
const prefs = { view: "grid" as const, size: "medium" as const, setView: noop, setSize: noop };

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
/** Fakes the server: the session answer, then `answer` for every other request, recording each. */
function fakeServer(answer: unknown) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
    sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json(answer);
  }) as unknown as typeof fetch;
  return sent;
}

describe("Files card rows", () => {
  test("each image offers Show in chat and Delete to the owner", () => {
    const html = row();
    expect(html).toContain('aria-label="Show in chat"');
    expect(html).toContain('aria-label="Delete"');
    expect(html).not.toContain('type="checkbox"');
  });
  test("a read-only dashboard shows no Delete, only Show in chat", () => {
    const html = row({ canWrite: false });
    expect(html).toContain("Show in chat");
    expect(html).not.toContain('aria-label="Delete"');
  });
  test("in select mode each image has a checkbox and the per-item actions step aside", () => {
    const html = row({ selecting: true, picked: true });
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked=""');
    expect(html).not.toContain("Show in chat");
  });
});

describe("selection", () => {
  test("toggle adds and removes, and never goes past the cap", () => {
    expect([...togglePick(new Set(), "a:0")]).toEqual(["a:0"]);
    expect([...togglePick(new Set(["a:0"]), "a:0")]).toEqual([]);
    const full = new Set(Array.from({ length: DELETE_MAX }, (_, i) => `m:${i}`));
    expect(togglePick(full, "x:0").size).toBe(DELETE_MAX);
  });
  test("Select all loaded takes the first 100 images, in list order, each by message and index", () => {
    const items = [item("u0", 2), ...Array.from({ length: DELETE_MAX + 5 }, (_, i) => item(`u${i + 1}`))];
    const all = pickAll(items);
    expect(all.size).toBe(DELETE_MAX);
    expect(all.has("u0:2")).toBe(true);
    expect(all.has(`u${DELETE_MAX}:0`)).toBe(false);
    expect(pickedItems(items, new Set(["u3:0", "u1:0"])).map((i) => i.uuid)).toEqual(["u1", "u3"]);
  });
  test("the bar: Select, then Select all loaded, Delete N and Cancel", () => {
    expect(renderToStaticMarkup(<SelectBar on={false} count={0} busy={false} onStart={noop} onAll={noop} onDelete={noop} onCancel={noop} />)).toContain(">Select</button>");
    const on = renderToStaticMarkup(<SelectBar on count={2} busy={false} onStart={noop} onAll={noop} onDelete={noop} onCancel={noop} />);
    expect(on).toContain("Select all loaded");
    expect(on).toContain(">Delete 2</button>");
    expect(on).toContain(">Cancel</button>");
    const none = renderToStaticMarkup(<SelectBar on count={0} busy={false} onStart={noop} onAll={noop} onDelete={noop} onCancel={noop} />);
    expect(none).toMatch(/disabled="" class="[^"]*text-tone-danger-fg/);
  });
});

describe("delete", () => {
  test("the confirm says what happens, and adds the other chats and the space freed when they apply", () => {
    const base = "Leaves Files and shows as deleted in its message. Undo or Restore for 30 days. Claude Code's transcript keeps its own copy.";
    expect(deleteConfirmText({ freesBytes: 0, otherChats: 0 })).toBe(base);
    expect(deleteConfirmText({ freesBytes: 2 * 1024 * 1024, otherChats: 2 })).toBe(`${base} Also shown in 2 other chats; it goes from there too. Frees 2.0 MB after 30 days.`);
  });
  test("the dry run and the delete send the images by message and index; Undo restores the batch", async () => {
    const answer: DeleteResult = { batch: null, deleted: 2, freesBytes: 10, otherChats: 0 };
    const sent = fakeServer(answer);
    await loadSession();
    expect(await deleteImages([{ uuid: "u1", idx: 0 }, { uuid: "u2", idx: 3 }], true)).toEqual(answer);
    await deleteImages([{ uuid: "u1", idx: 0 }]);
    await restoreImages("B1");
    expect(sent).toEqual([
      { url: "/api/storage/delete", method: "POST", body: { items: [{ uuid: "u1", idx: 0 }, { uuid: "u2", idx: 3 }], dryRun: true } },
      { url: "/api/storage/delete", method: "POST", body: { items: [{ uuid: "u1", idx: 0 }] } },
      { url: "/api/storage/restore", method: "POST", body: { batch: "B1" } },
    ]);
  });
  test("a failure says what failed", () => {
    const flow = { ask: null, busy: false, error: "Could not delete: host is down" } as unknown as ImageDelete;
    expect(renderToStaticMarkup(<DeleteFlowView flow={flow} />)).toContain("Could not delete: host is down");
  });
  test("the Undo toast lives outside the Files card: it shows from the store, so closing the drawer does not lose it", () => {
    expect(renderToStaticMarkup(<UndoDeleteToast />)).toBe("");
    setUndoOffer({ text: "Deleted 2 images.", batch: "B1" });
    try {
      const html = renderToStaticMarkup(<UndoDeleteToast />);
      expect(html).toContain("Deleted 2 images.");
      expect(html).toContain(">Undo</button>");
      expect(html).toContain("sm:w-[28rem]");
    } finally {
      setUndoOffer(null);
    }
    expect(renderToStaticMarkup(<UndoDeleteToast />)).toBe("");
  });
  test("while the Files card is in the open drawer the offer shows there, inline and clickable, and the page toast steps aside", () => {
    setUndoOffer({ text: "Deleted 2 images.", batch: "B2" });
    const removeHost = addUndoHost(); // what the bar's mount effect does in the drawer
    try {
      const bar = renderToStaticMarkup(<UndoDeleteBar />);
      expect(bar).toContain("Deleted 2 images.");
      expect(bar).toContain(">Undo</button>");
      expect(bar).toContain('role="status"');
      expect(renderToStaticMarkup(<UndoDeleteToast />)).toBe("");
    } finally {
      removeHost();
    }
    // The drawer closed (the card unmounted): the same offer moves to the page toast, once.
    const toast = renderToStaticMarkup(<UndoDeleteToast />);
    expect(toast).toContain("Deleted 2 images.");
    expect(toast.split(">Undo</button>")).toHaveLength(2);
    setUndoOffer(null);
    expect(renderToStaticMarkup(<UndoDeleteBar />)).toBe("");
  });
  test("a restore of the offer's batch by any path (a thumbnail's Restore) takes the stale offer away; another batch leaves it", () => {
    setUndoOffer({ text: "Deleted 1 image.", batch: "B4" });
    try {
      markRestored("B-other");
      expect(renderToStaticMarkup(<UndoDeleteToast />)).toContain("Deleted 1 image.");
      markRestored("B4", ["u1:0"]); // what ImageGrid does after a thumbnail's Restore
      expect(renderToStaticMarkup(<UndoDeleteToast />)).toBe("");
      expect(renderToStaticMarkup(<UndoDeleteBar />)).toBe("");
    } finally {
      setUndoOffer(null);
      resetDeleted();
    }
  });
  test("only the drawer's Files card hosts the offer; the docked card leaves it to the toast", async () => {
    globalThis.fetch = (async () => Response.json({ write: true, token: "t" })) as unknown as typeof fetch; // test-only token
    await loadSession();
    setUndoOffer({ text: "Deleted 1 image.", batch: "B3" });
    try {
      expect(renderToStaticMarkup(<ChatAttachments managerId="m1" refresh={0} prefs={prefs} inDrawer />)).toContain("Deleted 1 image.");
      expect(renderToStaticMarkup(<ChatAttachments managerId="m1" refresh={0} prefs={prefs} />)).not.toContain("Deleted 1 image.");
    } finally {
      setUndoOffer(null);
    }
  });
});

describe("toasts above drawers", () => {
  /** A stand-in for the region: records the popover calls (bun has no DOM). */
  const fakeRegion = (open: boolean) => {
    const calls: string[] = [];
    let shown = open;
    const el = { matches: () => shown, hidePopover: () => { calls.push("hide"); shown = false; }, showPopover: () => { calls.push("show"); shown = true; } };
    return { el: el as unknown as HTMLElement, calls };
  };
  test("each new toast shows the region again, last in the top layer, above a drawer opened since", () => {
    const open = fakeRegion(true);
    raiseRegion(open.el);
    expect(open.calls).toEqual(["hide", "show"]);
    const closed = fakeRegion(false);
    raiseRegion(closed.el);
    expect(closed.calls).toEqual(["show"]);
  });
});

describe("the Files card after a restore elsewhere", () => {
  test("its refresh key moves with every delete, restore or Undo in the tab, so it reads its list again", () => {
    const seen: string[] = [];
    const Probe = () => { seen.push(filesRefresh("m:1", useImagesVersion())); return null; };
    renderToStaticMarkup(<Probe />);
    imagesChanged();
    renderToStaticMarkup(<Probe />);
    markRestored("B9");
    renderToStaticMarkup(<Probe />);
    expect(new Set(seen).size).toBe(3);
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeleteResult } from "../src/attachments/storage.types.ts";
import { FileRow } from "../src/web/components/chat.attachments.list.tsx";
import { DeleteFlowView, type ImageDelete } from "../src/web/components/chat.attachments.delete.tsx";
import { canDelete, pickAll, pickedItems, SelectBar, togglePick, type ListedImage } from "../src/web/components/chat.attachments.select.tsx";
import { loadSession } from "../src/web/lib/api.write.ts";
import { DELETE_MAX, deleteConfirmText, deleteImages, restoreImages } from "../src/web/lib/storage.client.ts";

const SHA = "b".repeat(64); // test-only key
const item = (uuid: string, idx?: number): ListedImage => ({ key: SHA, mime: "image/png", size: 2048, uuid, kind: "user", by: "loopback", at: Date.UTC(2026, 11, 1), ...(idx === undefined ? {} : { idx }) });
const noop = () => {};
const row = (over: Partial<Parameters<typeof FileRow>[0]> = {}) =>
  renderToStaticMarkup(<FileRow it={item("u1", 0)} canWrite selecting={false} picked={false} busy={false} onToggle={noop} onDelete={noop} onLocate={noop} {...over} />);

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
    expect(html).toContain(">Show in chat</button>");
    expect(html).toContain(">Delete</button>");
    expect(html).not.toContain('type="checkbox"');
  });
  test("a read-only dashboard shows no Delete, only Show in chat", () => {
    const html = row({ canWrite: false });
    expect(html).toContain("Show in chat");
    expect(html).not.toContain(">Delete<");
  });
  test("an item that does not name its place in the message cannot be deleted", () => {
    expect(row({ it: item("u1") })).not.toContain(">Delete<");
    expect(canDelete(item("u1"))).toBe(false);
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
  test("Select all loaded takes the first 100 deletable images, in list order", () => {
    const items = [item("u0"), ...Array.from({ length: DELETE_MAX + 5 }, (_, i) => item(`u${i + 1}`, 0))];
    const all = pickAll(items);
    expect(all.size).toBe(DELETE_MAX);
    expect(all.has("u0:0")).toBe(false);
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
  test("after a delete a wide success toast offers Undo; a failure says what failed", () => {
    const flow = { ask: null, busy: false, error: "Could not delete: host is down", done: { text: "Deleted 2 images.", batch: "B1" } } as unknown as ImageDelete;
    const html = renderToStaticMarkup(<DeleteFlowView flow={flow} />);
    expect(html).toContain("Deleted 2 images.");
    expect(html).toContain(">Undo</button>");
    expect(html).toContain("sm:w-[28rem]");
    expect(html).toContain("Could not delete: host is down");
  });
});

import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AttachmentChips } from "../src/web/components/workspace.attach.chips.tsx";
import { chatDraftKey, DRAFT_IMAGE_TTL_MS, DRAFT_THUMB_MAX_CHARS, DRAFT_THUMBS_MAX_CHARS, loadDraft, newChatDraftKey, saveDraft, type DraftStore } from "../src/web/lib/chat.draft.ts";
import { DraftSaver } from "../src/web/lib/chat.draft.saver.ts";
import { draftOf, EXPIRED_IMAGE_NOTICE,restoredItems, stagedImage, type Attachment } from "../src/web/lib/workspace.attach.ts";

// The owner pastes a screenshot, leaves the page and comes back: the chip must show the picture again (the draft keeps a small preview
// with the staged id), and an image that cannot come back says so instead of leaving a bare "image.png".

function memory(): DraftStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, get length() { return map.size; }, key: (i) => [...map.keys()][i] ?? null, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}
const NOW = 1_800_000_000_000; // test-only
const ID = "11111111-1111-1111-1111-111111111111"; // test-only
const THUMB = "data:image/jpeg;base64,/9j/4AAQ"; // test-only
let n = 0;
const key = () => `a${++n}`;
const html = (items: Attachment[]) => renderToStaticMarkup(<AttachmentChips items={items} onRemove={() => {}} onInsert={() => {}} onDraw={() => {}} onUndoDraw={() => {}} />);
const pasted: Attachment = { key: "a0", name: "image.png", image: true, status: "done", progress: 100, id: ID, preview: "blob:gone", thumb: THUMB };

test("a pasted image's preview survives leave and return: save, reload the draft, restore, render the picture", () => {
  const s = memory();
  const saver = new DraftSaver(chatDraftKey("c1"), s);
  saver.update("my prompt", [stagedImage(pasted)]);
  saver.flush();

  const back = new DraftSaver(chatDraftKey("c1"), s); // the page is opened again: a new box reads the saved draft
  expect(back.stored.text).toBe("my prompt");
  const chips = restoredItems([], back.stored.images, key);
  expect(chips).toHaveLength(1);
  expect(chips[0]!.status).toBe("done");
  expect(chips[0]!.id).toBe(ID);
  const out = html(chips);
  expect(out).toContain(`src="${THUMB}"`);
  expect(out).not.toContain("image.png");
  expect(out).not.toContain("not available");
});

test("a restored image still has its id, so the draft keeps it and the send carries it", () => {
  const s = memory();
  saveDraft("chat:a", "t", [stagedImage(pasted)], NOW, s);
  const [chip] = restoredItems([], loadDraft("chat:a", NOW, s)!.images, key);
  expect(stagedImage(chip!)).toEqual({ id: ID, name: "image.png", thumb: THUMB });
});

test("an old draft without a preview says so on the chip, not a bare icon", () => {
  const out = html(restoredItems([], [{ id: ID, name: "image.png" }], key));
  expect(out).not.toContain("<img");
  expect(out).toContain("preview not available");
});

test("an image past the host's staging window comes back as a failed chip that says it expired; its id is not sent", () => {
  const s = memory();
  saveDraft("chat:a", "text stays", [stagedImage(pasted)], NOW, s);
  const d = loadDraft("chat:a", NOW + DRAFT_IMAGE_TTL_MS + 1, s)!;
  expect(d.text).toBe("text stays");
  const [chip] = restoredItems([], d.images, key);
  expect(chip!.status).toBe("error");
  expect(chip!.id).toBeUndefined();
  expect(html([chip!])).toContain(EXPIRED_IMAGE_NOTICE);
  // Written back it stays expired (never a picture to send again): it keeps its number until the owner removes it.
  saveDraft("chat:b", "x", draftOf("x", [chip!]).images, NOW, s);
  expect(loadDraft("chat:b", NOW, s)?.images).toEqual([{ id: ID, name: "image.png", expired: true }]);
});

test("text, pictures and numbers stay in step over a page switch", () => {
  const s = memory();
  const at = (n: number): Attachment => ({ ...pasted, key: `k${n}`, id: `id-${n}` });
  const box = draftOf("[Image 1] then [gambar 2], not [Image 3]", [at(1), at(2)]);
  const saver = new DraftSaver(chatDraftKey("c1"), s);
  saver.update(box.text, box.images);
  saver.flush();
  const back = new DraftSaver(chatDraftKey("c1"), s);
  expect(back.stored.text).toBe("[Image 1] then [gambar 2], not [Image 3]");
  expect(restoredItems([], back.stored.images, key).map((a) => a.id)).toEqual(["id-1", "id-2"]);
});

test("a picture that cannot come back (still uploading, failed) leaves the draft with its marks, and the rest move up", () => {
  const up: Attachment = { ...pasted, key: "k1", id: undefined, status: "uploading" };
  const failed: Attachment = { ...pasted, key: "k3", id: undefined, status: "error", error: "Upload failed (500)." };
  const box = draftOf("like [Image 1], [Image 2] and [Image 3] or [Image 4].", [up, { ...pasted, id: "id-2" }, failed, { ...pasted, id: "id-4" }]);
  expect(box.images.map((i) => i.id)).toEqual(["id-2", "id-4"]);
  expect(box.text).toBe("like, [Image 1] and or [Image 2].");
});

test("a picture whose drawn copy is still going up is kept as it was, with its number", () => {
  const drawn: Attachment = { ...pasted, id: undefined, thumb: undefined, status: "uploading", progress: 40, original: { id: ID, thumb: THUMB, preview: "blob:gone" } };
  expect(draftOf("see [Image 1]", [drawn])).toEqual({ text: "see [Image 1]", images: [{ id: ID, name: "image.png", thumb: THUMB }] });
});

test("an expired picture holds its number for the pictures after it, also on the visit after", () => {
  const s = memory();
  const [gone] = restoredItems([], [{ id: "old", expired: true }], key);
  const box = draftOf("[Image 1] and [Image 2]", [gone!, { ...pasted, id: "new" }]);
  const first = new DraftSaver(chatDraftKey("c2"), s);
  first.update(box.text, box.images);
  first.flush();
  const back = new DraftSaver(chatDraftKey("c2"), s);
  expect(back.stored.text).toBe("[Image 1] and [Image 2]");
  back.update(back.stored.text, []); // the first render, before the chips are back: leaving now must not drop them
  back.flush();
  const chips = restoredItems([], new DraftSaver(chatDraftKey("c2"), s).stored.images, key);
  expect(chips.map((a) => [a.status, a.id])).toEqual([["error", undefined], ["done", "new"]]);
});

test("previews are capped per image and per draft; the ids always stay", () => {
  const s = memory();
  const big = "d".repeat(DRAFT_THUMB_MAX_CHARS + 1);
  const mid = "m".repeat(DRAFT_THUMB_MAX_CHARS);
  const imgs = [{ id: "i0", thumb: big }, ...Array.from({ length: 8 }, (_, i) => ({ id: `i${i + 1}`, thumb: mid }))];
  saveDraft("chat:a", "", imgs, NOW, s);
  const got = loadDraft("chat:a", NOW, s)!.images;
  expect(got.map((i) => i.id)).toEqual(imgs.map((i) => i.id));
  expect(got[0]!.thumb).toBeUndefined();
  const total = got.reduce((t, i) => t + (i.thumb?.length ?? 0), 0);
  expect(total).toBeLessThanOrEqual(DRAFT_THUMBS_MAX_CHARS);
  expect(got.some((i) => i.thumb === undefined)).toBe(true);
});

test("one chat's or project's images never show in another's box", () => {
  const s = memory();
  saveDraft(chatDraftKey("c1"), "one", [stagedImage(pasted)], NOW, s);
  expect(loadDraft(chatDraftKey("c2"), NOW, s)).toBeUndefined();
  expect(loadDraft(newChatDraftKey("c1"), NOW, s)).toBeUndefined();
});

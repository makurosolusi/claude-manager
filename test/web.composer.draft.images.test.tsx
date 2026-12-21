import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AttachmentChips } from "../src/web/components/workspace.attach.chips.tsx";
import { chatDraftKey, DRAFT_IMAGE_TTL_MS, DRAFT_THUMB_MAX_CHARS, DRAFT_THUMBS_MAX_CHARS, loadDraft, newChatDraftKey, saveDraft, type DraftStore } from "../src/web/lib/chat.draft.ts";
import { DraftSaver } from "../src/web/lib/chat.draft.saver.ts";
import { EXPIRED_IMAGE_NOTICE, restoredItems, stagedImage, type Attachment } from "../src/web/lib/workspace.attach.ts";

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
const html = (items: Attachment[]) => renderToStaticMarkup(<AttachmentChips items={items} onRemove={() => {}} />);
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
  // An expired image is never written back.
  saveDraft("chat:b", "x", d.images, NOW, s);
  expect(loadDraft("chat:b", NOW, s)?.images).toEqual([]);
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

import { expect, test } from "bun:test";
import { splitPasted, withPasted } from "../src/attachments/pasted.text.ts";
import { chatDraftKey, clearDraft, DRAFT_IMAGE_TTL_MS, DRAFT_TTL_MS, loadDraft, newChatDraftKey, pruneDrafts, saveDraft, type DraftStore } from "../src/web/lib/chat.draft.ts";

/** A Map-backed Storage (test-only). */
function memory(): DraftStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}
const NOW = 1_800_000_000_000; // test-only
const img = [{ id: "11111111-1111-1111-1111-111111111111", name: "shot.png" }]; // test-only

test("a draft is saved per chat and restored with its images", () => {
  const s = memory();
  saveDraft(chatDraftKey("a"), "hello", img, NOW, s);
  saveDraft(chatDraftKey("b"), "other", [], NOW, s);
  expect(loadDraft(chatDraftKey("a"), NOW, s)).toEqual({ text: "hello", images: img, at: NOW });
  expect(loadDraft(chatDraftKey("b"), NOW, s)?.text).toBe("other");
  expect(loadDraft(newChatDraftKey("a"), NOW, s)).toBeUndefined();
});

test("the last write wins (two tabs)", () => {
  const s = memory();
  saveDraft("chat:a", "from tab 1", [], NOW, s);
  saveDraft("chat:a", "from tab 2", [], NOW + 1, s);
  expect(loadDraft("chat:a", NOW + 2, s)?.text).toBe("from tab 2");
});

test("clearing (a successful send) and saving an empty box both remove the draft; a failed send leaves it", () => {
  const s = memory();
  saveDraft("chat:a", "unsent", [], NOW, s);
  // A failed send never calls clearDraft: the draft is still there.
  expect(loadDraft("chat:a", NOW, s)?.text).toBe("unsent");
  clearDraft("chat:a", s);
  expect(loadDraft("chat:a", NOW, s)).toBeUndefined();
  saveDraft("chat:a", "again", [], NOW, s);
  saveDraft("chat:a", "", [], NOW, s);
  expect(s.map.size).toBe(0);
});

test("a draft of three million characters with two pasted blocks comes back identical", () => {
  const s = memory();
  const text = withPasted("see these", ["a".repeat(1_500_000), "b".repeat(1_500_000)]);
  expect(saveDraft("chat:a", text, [], NOW, s)).toBe(true);
  expect(loadDraft("chat:a", NOW, s)?.text).toBe(text);
  expect(splitPasted(loadDraft("chat:a", NOW, s)!.text).pasted).toHaveLength(2);
});

/** A storage that refuses a value longer than `max` characters, as a full one does. */
function full(max: number) {
  const s = memory();
  const put = s.setItem;
  s.setItem = (k, v) => { if (v.length > max) throw new Error("QuotaExceededError"); put(k, v); };
  return s;
}

test("a full storage: the previews go first; still refused, the older draft stays and the saver says so until a save works", () => {
  const s = full(400);
  const a = new DraftSaver("chat:a", s);
  const pictured = [{ ...img[0]!, thumb: "t".repeat(500) }];
  a.update("with a picture", pictured);
  a.flush();
  expect([a.unkept, loadDraft("chat:a", Date.now(), s)?.text]).toEqual([false, "with a picture"]);
  expect(loadDraft("chat:a", Date.now(), s)?.images).toEqual(img);
  a.update("x".repeat(1000), []);
  a.flush();
  expect([a.unkept, loadDraft("chat:a", Date.now(), s)?.text]).toEqual([true, "with a picture"]);
  a.update("x".repeat(999), []);
  a.flush(); // tried again, refused again
  expect(a.unkept).toBe(true);
  a.update("short", []);
  a.flush();
  expect([a.unkept, loadDraft("chat:a", Date.now(), s)?.text]).toEqual([false, "short"]);
  a.update("x".repeat(1000), []);
  a.flush();
  a.update("", []);
  a.flush();
  expect([a.unkept, s.map.size]).toEqual([false, 0]);
});

test("after the host's staging window the text is kept and the images come back marked expired", () => {
  const s = memory();
  saveDraft("chat:a", "text", img, NOW, s);
  const later = NOW + DRAFT_IMAGE_TTL_MS + 1;
  expect(loadDraft("chat:a", later, s)).toEqual({ text: "text", images: [{ ...img[0]!, expired: true }], at: NOW });
});

test("drafts older than 30 days (and unreadable ones) are pruned; fresh and foreign keys stay", () => {
  const s = memory();
  saveDraft("chat:old", "old", [], NOW, s);
  saveDraft("chat:fresh", "fresh", [], NOW + DRAFT_TTL_MS, s);
  s.setItem("cm.draft.chat:bad", "{not json");
  s.setItem("unrelated", "keep");
  expect(pruneDrafts(NOW + DRAFT_TTL_MS + 1, s)).toBe(2);
  expect(loadDraft("chat:old", NOW + DRAFT_TTL_MS + 1, s)).toBeUndefined();
  expect(loadDraft("chat:fresh", NOW + DRAFT_TTL_MS + 1, s)?.text).toBe("fresh");
  expect(s.getItem("unrelated")).toBe("keep");
});

test("a full or unavailable storage does not throw", () => {
  const broken: DraftStore = { length: 0, key: () => null, getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("quota"); }, removeItem: () => { throw new Error("denied"); } };
  expect(() => saveDraft("chat:a", "x", [], NOW, broken)).not.toThrow();
  expect(loadDraft("chat:a", NOW, broken)).toBeUndefined();
  expect(() => clearDraft("chat:a", broken)).not.toThrow();
});

// The box's rules (DraftSaver): debounced save, restore, hold across a send, clear only on success.
import { DraftSaver } from "../src/web/lib/chat.draft.saver.ts";

test("typing then flushing saves; a new saver for the same key restores text and images", () => {
  const s = memory();
  const a = new DraftSaver("chat:a", s);
  a.update("half a prompt", img);
  a.flush();
  const b = new DraftSaver("chat:a", s);
  expect(b.stored.text).toBe("half a prompt");
  expect(b.stored.images).toEqual(img);
});

test("a successful send clears the draft", () => {
  const s = memory();
  const a = new DraftSaver("chat:a", s);
  a.update("send me", []);
  a.flush();
  a.hold();
  a.update("", []); // the box empties on send
  a.flush(); // unmount mid-send: must not wipe the draft
  expect(loadDraft("chat:a", Date.now(), s)?.text).toBe("send me");
  a.sent();
  expect(loadDraft("chat:a", Date.now(), s)).toBeUndefined();
});

test("a failed send keeps the draft (sent() is never called)", () => {
  const s = memory();
  const a = new DraftSaver("chat:a", s);
  a.update("keep me", []);
  a.flush();
  a.hold();
  a.update("", []);
  a.flush();
  expect(new DraftSaver("chat:a", s).stored.text).toBe("keep me");
});

test("text typed while a send is in flight survives that send's success", () => {
  const s = memory();
  const a = new DraftSaver("chat:a", s);
  a.update("first", []);
  a.flush();
  a.hold();
  a.update("", []);
  a.update("second thought", []);
  a.flush();
  a.sent();
  expect(loadDraft("chat:a", Date.now(), s)?.text).toBe("second thought");
});

test("the box is not saved without the stored images until they are back", () => {
  const s = memory();
  saveDraft("chat:a", "t", img, Date.now(), s);
  const a = new DraftSaver("chat:a", s);
  a.update("t!", []); // mounted, images not restored yet
  a.flush();
  expect(loadDraft("chat:a", Date.now(), s)?.images).toEqual(img);
  a.update("t!", img);
  a.flush();
  expect(loadDraft("chat:a", Date.now(), s)?.text).toBe("t!");
});

test("words added to the stored draft are told apart from a draft that is another one, and from a box that holds something newer", () => {
  const s = memory();
  const box = new DraftSaver("chat:a", s);
  expect(box.added()).toBeNull(); // nothing stored
  saveDraft("chat:a", "Check the plan.", [], Date.now(), s);
  expect(box.added()).toBe("Check the plan.");
  box.update("mine", []);
  expect(box.added()).toBeNull(); // typed since: not saved yet
  box.flush();
  expect(box.added()).toBeNull();
  saveDraft("chat:a", "mine\n\nCheck the plan.", [], Date.now(), s);
  expect(box.added()).toBe("Check the plan.");
  saveDraft("chat:a", "another tab's", [], Date.now(), s);
  expect(box.added()).toBeNull();
  box.update("", []);
  box.hold(); // a send on its way: its own words are still stored
  expect(box.added()).toBeNull();
});

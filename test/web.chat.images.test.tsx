import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MISSING } from "../src/attachments/attachments.types.ts";
import { senderOf } from "../src/web/components/chat.attachments.list.tsx";
import { DeletedActions, failReason, fmtBytes, ImageGrid, LOAD_FAILED, LocateLink, RESTORED_RELOAD, thumbUrl, TrashedActions } from "../src/web/components/chat.images.tsx";
import { loadSession } from "../src/web/lib/api.write.ts";
import { deletedOf, markDeleted, markRestored, resetDeleted } from "../src/web/lib/attachments.deleted.ts";
import { ToolBlocks } from "../src/web/components/chat.tool.blocks.tsx";
import { UserBubble, withSentNames } from "../src/web/components/workspace.message.tsx";
import { applyEvent, emptyChat } from "../src/web/lib/managers.model.ts";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { restoredItems } from "../src/web/lib/workspace.attach.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";

const SHA = "a".repeat(64); // test-only key
const png = { key: SHA, mime: "image/png", size: 2048 };

describe("images in the chat", () => {
  test("a user bubble shows a thumbnail grid with name and size, a skeleton while loading", () => {
    const html = renderToStaticMarkup(<UserBubble images={[{ ...png, name: "screen.png" }]}>look</UserBubble>);
    expect(html).toContain(`src="/api/attachments/${SHA}?size=thumb"`);
    expect(html).toContain('alt="screen.png"');
    expect(html).toContain("screen.png · 2 KB");
    expect(html).toContain('data-testid="image-skeleton"');
    expect(html).toContain('aria-label="Open screen.png"');
    expect(html).toContain("look");
  });

  test("an image that cannot load shows a placeholder with the reason, never nothing", () => {
    const html = renderToStaticMarkup(<ImageGrid images={[{ mime: "image/png", size: 10, missing: MISSING.removed }]} />);
    expect(html).toContain(MISSING.removed);
    expect(html).toContain(`aria-label="Image 1: ${MISSING.removed}"`);
    expect(html).not.toContain("<img");
  });

  test("a tool result's screenshot renders in its tool block", () => {
    const html = renderToStaticMarkup(<ToolBlocks tool={{ id: "t", name: "mcp__browser__screenshot", input: {}, status: "done", preview: "", images: [png] }} />);
    expect(html).toContain(`src="/api/attachments/${SHA}?size=thumb"`);
  });

  test("the chat loads the small preview of a stored image; a transcript image has none", () => {
    expect(thumbUrl(SHA)).toBe(`/api/attachments/${SHA}?size=thumb`);
    const tkey = "t.4b0cf840-1111-4222-8333-44445555aaaa.10.0"; // test-only transcript key
    expect(thumbUrl(tkey)).toBe(`/api/attachments/${tkey}`);
  });

  test("the live user event keeps its images; the send answer adds their names", () => {
    const s = applyEvent(emptyChat(), { type: "user", uuid: "u1", text: "hi", images: [png] } as never);
    expect(s.messages[0]!.images).toEqual([png]);
    expect(withSentNames(s.messages[0]!.images, [{ ...png, name: "a.png" }])).toEqual([{ ...png, name: "a.png" }]);
    expect(withSentNames(undefined, [{ ...png, name: "a.png" }])).toEqual([{ ...png, name: "a.png" }]);
    expect(withSentNames(undefined, undefined)).toBeUndefined();
  });

  test("sizes and senders read plainly", () => {
    expect([fmtBytes(820), fmtBytes(34 * 1024), fmtBytes(2.4 * 1024 * 1024), fmtBytes(undefined)]).toEqual(["820 B", "34 KB", "2.4 MB", ""]);
    expect([senderOf({ kind: "user", by: "loopback" }), senderOf({ kind: "user", by: "dev-1" }), senderOf({ kind: "tool", by: "tool" })]).toEqual(["You", "You (another device)", "A tool"]);
  });
});

describe("a failed send with images", () => {
  test("says how many images were not sent and puts them back in the message box", () => {
    const html = renderToStaticMarkup(<ChatThread view={emptyView()} earlier={{ items: [], before: null, loading: false, error: null } as never} onLoadEarlier={() => {}} hasTranscript={false}
      pending={[{ key: "k", text: "see", imageCount: 2, error: "host is down" }]} onDismissPending={() => {}} running={false} crew={{ speaker: CLAUDE_SPEAKER }} />);
    expect(html).toContain("Not sent: host is down 2 images were not sent; they are back in the message box.");
    let n = 0;
    const back = restoredItems([], [{ id: "s1", name: "a.png" }, { id: "s2" }], () => `r${++n}`);
    expect(back).toEqual([
      { key: "r1", name: "a.png", image: true, status: "done", progress: 100, id: "s1" },
      { key: "r2", name: "pasted image", image: true, status: "done", progress: 100, id: "s2" },
    ]);
    expect(restoredItems(back, [{ id: "s1" }], () => "x")).toHaveLength(2);
  });
});


describe("an image whose chats are all in the trash", () => {
  const BATCH = "20261215T000000000Z-abcd1234"; // test-only trash batch
  const SID = "4b0cf840-1111-4222-8333-44445555aaaa"; // test-only session id

  test("the server's answer carries the reason, the batch and the chats; anything else reads as a plain failure", async () => {
    const real = globalThis.fetch;
    const answer = (body: unknown) => { globalThis.fetch = (async () => Response.json(body, { status: 404 })) as unknown as typeof fetch; };
    try {
      answer({ error: MISSING.trashed, reason: "trashed", batch: BATCH, sessions: [SID, 7] });
      expect(await failReason("/api/attachments/x")).toEqual({ error: MISSING.trashed, reason: "trashed", batch: BATCH, sessions: [SID] });
      answer({ nope: 1 });
      expect(await failReason("/api/attachments/x")).toEqual({ error: LOAD_FAILED });
    } finally {
      globalThis.fetch = real;
    }
  });

  test("the placeholder says why in plain words and offers Restore; no link to the deleted chat, which has no page until it is back", () => {
    const html = renderToStaticMarkup(<TrashedActions failure={{ error: MISSING.trashed, reason: "trashed", batch: BATCH, sessions: [SID] }} onRestored={() => {}} />);
    expect(MISSING.trashed).toBe("This image is in the trash: every chat that showed it was deleted.");
    expect(html).toContain(">Restore</button>");
    expect(html).not.toContain("#/sessions/");
  });

  test("after Restore, Locate opens the chat it came back with in Workspace, reopening it when it is not open", () => {
    expect(renderToStaticMarkup(<LocateLink session={SID} />)).toBe(`<a href="#/workspace?chat=${SID}&amp;reopen=1" class="text-xs underline">Locate its chat</a>`);
  });

  test("no actions for an image that is missing for another reason", () => {
    expect(renderToStaticMarkup(<TrashedActions failure={{ error: MISSING.removed }} onRestored={() => {}} />)).toBe("");
  });
});

describe("an image the owner deleted", () => {
  const BATCH = "20261215T000000000Z-img-abcd1234"; // test-only batch
  const UNTIL = Date.UTC(2027, 0, 14, 12);
  const real = globalThis.fetch;
  /** The session answer the write check reads. */
  const session = async (write: boolean) => {
    globalThis.fetch = (async () => Response.json({ write, token: "t" })) as unknown as typeof fetch; // test-only token
    await loadSession();
  };
  afterEach(() => { globalThis.fetch = real; resetDeleted(); });

  test("the chat shows the placeholder with Restore and until when, never the image", async () => {
    await session(true);
    const html = renderToStaticMarkup(<UserBubble owner="u1" images={[{ ...png, missing: MISSING.deleted, deleted: { batch: BATCH, until: UNTIL } }]}>look</UserBubble>);
    expect(html).toContain(MISSING.deleted);
    expect(MISSING.deleted).toBe("You deleted this image.");
    expect(html).toContain(">Restore</button>");
    expect(html).toContain(`Until ${new Date(UNTIL).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`);
    expect(html).not.toContain("<img");
  });

  test("a read-only dashboard shows the placeholder without Restore", async () => {
    await session(false);
    const html = renderToStaticMarkup(<ImageGrid owner="u1" images={[{ ...png, missing: MISSING.deleted, deleted: { batch: BATCH, until: UNTIL } }]} />);
    expect(html).toContain(MISSING.deleted);
    expect(html).not.toContain("Restore");
    expect(renderToStaticMarkup(<DeletedActions deleted={{ batch: BATCH, until: UNTIL }} onRestored={() => {}} />)).toBe("");
  });

  test("a delete in this tab switches the image at once; Restore or Undo brings it back", () => {
    const grid = () => renderToStaticMarkup(<ImageGrid owner="u1" images={[png, { ...png, key: "f".repeat(64) }]} />);
    expect(grid()).not.toContain(MISSING.deleted);
    markDeleted([{ uuid: "u1", idx: 1 }], BATCH, UNTIL);
    const after = grid();
    expect(after).toContain(MISSING.deleted);
    expect(after).toContain(`src="/api/attachments/${SHA}?size=thumb"`);
    expect(after).not.toContain("f".repeat(64));
    markRestored(BATCH);
    expect(grid()).not.toContain(MISSING.deleted);
  });

  test("a delete mark names the image by its index, not its position, when the message has a gap", () => {
    const other = "f".repeat(64);
    // The message lost its image 0 (gone from disk and transcript): position 0 is index 1, position 1 is index 2.
    const grid = () => renderToStaticMarkup(<ImageGrid owner="u1" images={[{ ...png, idx: 1 }, { ...png, key: other, idx: 2 }]} />);
    markDeleted([{ uuid: "u1", idx: 2 }], BATCH, UNTIL);
    const html = grid();
    expect(html).toContain(`src="/api/attachments/${SHA}?size=thumb"`); // index 1 still shows
    expect(html).not.toContain(other); // index 2 is the deleted one
    expect(html).toContain(MISSING.deleted);
    markRestored(BATCH);
  });

  test("this tab's mark wins over the ref; a restored ref with no key asks for a reload", () => {
    const ref = { ...png, deleted: { batch: BATCH, until: UNTIL } };
    expect(deletedOf(ref, undefined)).toEqual(ref.deleted);
    expect(deletedOf(ref, "restored")).toBeNull();
    expect(deletedOf(png, { batch: "B2", until: 1 })).toEqual({ batch: "B2", until: 1 });
    markRestored(BATCH, ["u1:0"]);
    expect(renderToStaticMarkup(<ImageGrid owner="u1" images={[{ mime: "image/png", missing: MISSING.deleted, deleted: { batch: BATCH, until: UNTIL } }]} />)).toContain(RESTORED_RELOAD);
  });
});

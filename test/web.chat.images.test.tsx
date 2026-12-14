import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MISSING } from "../src/attachments/attachments.types.ts";
import { senderOf } from "../src/web/components/chat.attachments.list.tsx";
import { fmtBytes, ImageGrid } from "../src/web/components/chat.images.tsx";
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
    expect(html).toContain(`src="/api/attachments/${SHA}"`);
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
    expect(html).toContain(`src="/api/attachments/${SHA}"`);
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


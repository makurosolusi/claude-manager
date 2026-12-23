import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PictureContext } from "../src/web/components/chat.picture.mark.tsx";
import { ImageGrid } from "../src/web/components/chat.images.tsx";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { Prose } from "../src/web/components/workspace.message.tsx";
import { markDeleted, resetDeleted } from "../src/web/lib/attachments.deleted.ts";
import { failedNumbers, pastedWords } from "../src/web/lib/picture.marks.use.ts";
import { picturesOf, pictureTrail } from "../src/web/lib/picture.trail.ts";
import type { Attachment } from "../src/web/lib/workspace.attach.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import { MISSING } from "../src/attachments/attachments.types.ts";

const png = (c: string, more = {}) => ({ key: c.repeat(64), mime: "image/png", size: 2048, ...more }); // test-only keys
const opens = (html: string) => [...html.matchAll(/aria-label="Open image (\d+)"[^>]*>([^<]*)</g)].map((m) => [Number(m[1]), m[2]]);
afterEach(resetDeleted);

type Msg = { id: string; role: "user" | "assistant"; text: string; images?: object[] };
const viewOf = (messages: Msg[], streaming = {}) => { const v = emptyView(); return { ...v, chat: { ...v.chat, streaming, messages: messages.map((m) => ({ toolIds: [], ...m })) } } as never; };
const NO_EARLIER = { items: [], before: null, loading: false, error: null } as never;
const thread = (messages: Msg[], o: { streaming?: object; earlier?: Msg[]; pending?: object[] } = {}) =>
  renderToStaticMarkup(<ChatThread view={viewOf(messages, o.streaming)} earlier={{ items: (o.earlier ?? []).map((m) => ({ ts: null, tools: [], ...m })), before: null, loading: false, error: null } as never}
    onLoadEarlier={() => {}} hasTranscript={false} pending={(o.pending ?? []) as never} onDismissPending={() => {}} running={false} crew={{ speaker: CLAUDE_SPEAKER }} />);

describe("marks in the chat", () => {
  test("in the owner's message each opens its picture; a number it does not have stays text", () => {
    const html = thread([{ id: "u1", role: "user", text: "make [Image 1] like [gambar 2], not [Image 3]", images: [png("a"), png("b")] }]);
    expect(opens(html)).toEqual([[1, "Image 1"], [2, "gambar 2"]]);
    expect(html).toContain("[Image 3]");
  });

  test("in an answer each opens the owner's latest message before it that has that picture", () => {
    const trail = pictureTrail([
      { id: "a0", role: "assistant" }, { id: "u1", role: "user", images: [png("a"), png("b")] }, { id: "a1", role: "assistant" },
      { id: "u2", role: "user", images: [png("c")] }, { id: "u3", role: "user" }, { id: "a2", role: "assistant" },
    ]);
    const keys = (id: string) => [...trail.at.get(id)!].map(([n, s]) => [n, s.images[s.index]!.key![0]]);
    expect(keys("a0")).toEqual([]);
    expect(keys("a1")).toEqual([[1, "a"], [2, "b"]]);
    expect(keys("a2")).toEqual([[1, "c"], [2, "b"]]);
    expect(keys("u3")).toEqual([]); // his own words mean his own pictures only
    const html = thread([{ id: "u1", role: "user", text: "look", images: [png("a"), png("b")] }, { id: "a1", role: "assistant", text: "- **[Image 2]** is `src/a.ts`, see [Image 5]" }], { streaming: { a2: { text: "and [Image 1]" } } });
    expect(opens(html)).toEqual([[2, "Image 2"], [1, "Image 1"]]);
  });

  test("history read from the transcript works the same, and so does the plain list", () => {
    const said: Msg[] = [{ id: "u1", role: "user", text: "see [Image 1]", images: [png("a")] }, { id: "a1", role: "assistant", text: "[Image 1] is fine" }];
    expect(opens(thread([], { earlier: said }))).toHaveLength(2);
    expect(opens(renderToStaticMarkup(<MessageList view={viewOf(said)} earlier={NO_EARLIER} onLoadEarlier={() => {}} pending={[]} onDismissPending={() => {}} hasTranscript={false} />))).toHaveLength(2);
  });

  test("while a message is on its way its marks open the pictures the host stored", () => {
    expect(opens(thread([], { pending: [{ key: "k", text: "see [Image 1]", uuid: "u9", imageCount: 1, images: [png("a")] }] }))).toEqual([[1, "Image 1"]]);
  });

  test("a deleted or missing picture gives plain text, and the other numbers stay", () => {
    markDeleted([{ uuid: "u1", idx: 0 }], "b", 1);
    const html = thread([{ id: "u1", role: "user", text: "[Image 1] [Image 2] [Image 3]", images: [png("a"), { mime: "image/png", missing: MISSING.removed }, png("c")] }]);
    expect(opens(html)).toEqual([[3, "Image 3"]]);
    expect(html).toContain("[Image 1]");
    expect(html).toContain("[Image 2]");
  });

  test("outside a chat, in code and in a link a mark is only text", () => {
    expect(opens(renderToStaticMarkup(<Prose text="see [Image 1]" />))).toEqual([]);
    const html = renderToStaticMarkup(<PictureContext.Provider value={picturesOf([png("a")], "u1")}><Prose text={"`[Image 1]` and [Image 1](https://example.com)"} /></PictureContext.Provider>);
    expect(opens(html)).toEqual([]);
    expect(html).toContain('href="https://example.com"');
  });
});

describe("numbers on a sent message's pictures", () => {
  const badges = (html: string) => [...html.matchAll(/tabular-nums">(\d+)</g)].map((m) => Number(m[1]));
  test("show when there is more than one; an image carried from an earlier message has none", () => {
    expect(badges(renderToStaticMarkup(<ImageGrid numbered images={[png("a"), png("b", { name: "login.png" })]} />))).toEqual([1, 2]);
    expect(badges(renderToStaticMarkup(<ImageGrid numbered images={[png("a")]} />))).toEqual([]);
    const html = renderToStaticMarkup(<ImageGrid numbered images={[png("a", { earlier: true }), png("b")]} />);
    expect(badges(html)).toEqual([1]);
    expect(html).toContain("Earlier image");
    expect(badges(renderToStaticMarkup(<ImageGrid images={[png("a"), png("b")]} />))).toEqual([]); // a tool's images carry no marks
  });
});

describe("the message box", () => {
  const item = (key: string, status: Attachment["status"], image = true): Attachment => ({ key, name: key, image, status, progress: 0 });
  test("knows which numbers lost their upload just now", () => {
    const before = new Map([["a", "done"], ["f", "uploading"], ["b", "uploading"], ["c", "error"]] as const);
    expect(failedNumbers([item("a", "done"), item("f", "error", false), item("b", "error"), item("c", "error")], before)).toEqual([2]);
    expect(failedNumbers([item("old", "error")], new Map())).toEqual([]); // restored as expired: it keeps its marks
  });

  test("keeps the words pasted with a picture, but not the file names a file manager adds", () => {
    expect(pastedWords("Total\t12", [{ name: "image.png" }])).toBe("Total\t12");
    expect(pastedWords("shot.png\n/Users/me/b.png", [{ name: "shot.png" }, { name: "b.png" }])).toBe("");
    expect(pastedWords("", [{ name: "image.png" }])).toBe("");
  });
});

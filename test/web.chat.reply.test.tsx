import { beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { ReplyStrip } from "../src/web/components/workspace.reply.to.tsx";
import { getReply, gist, sendWithReply, setReply, takeReply } from "../src/web/lib/chat.reply.ts";
import { replyBlock, splitReply, type ReplyRef } from "../src/tasks/reply.line.ts";

const stored = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
} as Storage;

const ref: ReplyRef = { id: "msg_01Ab", mine: false, at: "2026-12-25T14:03:00", text: "The build is green." };
const noop = () => {};
const earlier = { items: [], before: null, loading: false, error: null } as never;
const view = () => [
  { type: "user", uuid: "u1", text: "run the build" },
  { type: "message", msgId: "m1", text: "The build is green.", toolUses: [] },
].reduce((v, ev) => reduceView(v, ev as never), emptyView());
const thread = (chatId?: string, pending: { key: string; text: string }[] = []) =>
  renderToStaticMarkup(<ChatThread view={view()} earlier={earlier} onLoadEarlier={noop} hasTranscript={false} pending={pending} onDismissPending={noop} running={false} chatId={chatId} />);

beforeEach(() => { setReply("c1", null); });

describe("the pending reply", () => {
  test("is kept per chat and in the browser, so a reload still has it", () => {
    setReply("c1", ref);
    expect(getReply("c1")).toEqual(ref);
    expect(getReply("c2")).toBeNull();
    expect(JSON.parse(stored.get("cm.reply.c1")!)).toEqual(ref);
    stored.set("cm.reply.reloaded", stored.get("cm.reply.c1")!);
    expect(getReply("reloaded")).toEqual(ref);
    stored.set("cm.reply.broken", "{not json");
    expect(getReply("broken")).toBeNull();
    setReply("c1", null);
    expect(stored.has("cm.reply.c1")).toBe(false);
  });

  test("goes in front of his words, and the strip is gone at once", async () => {
    setReply("c1", ref);
    let sent = "";
    let during: ReplyRef | null = ref;
    await sendWithReply("c1", "ship it", async (t) => { sent = t; during = getReply("c1"); return true; });
    expect(sent).toBe(`${replyBlock(ref)}ship it`);
    expect(during).toBeNull();
    expect(getReply("c1")).toBeNull();
  });

  test("comes back when the send fails, unless another reply was picked meanwhile", async () => {
    setReply("c1", ref);
    await sendWithReply("c1", "ship it", async () => false);
    expect(getReply("c1")).toEqual(ref);
    const other = { ...ref, id: "u1", mine: true };
    await sendWithReply("c1", "ship it", async () => { setReply("c1", other); return false; });
    expect(getReply("c1")).toEqual(other);
  });

  test("a command goes as it is and the reply stays", async () => {
    setReply("c1", ref);
    let sent = "";
    await sendWithReply("c1", "/compact", async (t) => { sent = t; return true; });
    expect(sent).toBe("/compact");
    expect(getReply("c1")).toEqual(ref);
  });

  test("editing a sent message puts the words back and the same reply pending", () => {
    for (const r of [ref, { ...ref, text: "word ".repeat(100) }, { ...ref, part: "green" }]) {
      const block = replyBlock(r);
      expect(takeReply("c1", `${block}ship it`)).toBe("ship it");
      expect(replyBlock(getReply("c1")!)).toBe(block);
    }
    setReply("c1", ref);
    expect(takeReply("c1", "plain words")).toBe("plain words");
    expect(getReply("c1")).toEqual(ref);
  });
});

describe("on the page", () => {
  test("his messages and the manager's each get a Reply button, only where he can reply", () => {
    const html = thread("c1");
    expect(html).toContain('aria-label="Reply to: run the build"');
    expect(html).toContain('aria-label="Reply to: The build is green."');
    expect(thread()).not.toContain("Reply to:");
  });

  test("the strip says whom he answers and offers to drop it", () => {
    expect(renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />)).toBe("");
    setReply("c1", ref);
    const theirs = renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />);
    expect(theirs).toContain('role="group" aria-label="Replying to rabbit"');
    expect(theirs).toContain("The build is green.");
    expect(theirs).toContain('aria-label="Never mind"');
    setReply("c1", { ...ref, mine: true });
    expect(renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />)).toContain('aria-label="Replying to your message"');
  });

  test("a sent reply shows a quote over his words, never the raw line", () => {
    const sent = `${replyBlock(ref)}ship it`;
    const html = renderToStaticMarkup(<SentText text={sent}>{(t) => <b>{t}</b>}</SentText>);
    expect(html).toContain('data-reply-to="msg_01Ab"');
    expect(html).toContain("The manager&#x27;s message");
    expect(html).toContain("<b>ship it</b>");
    expect(html).not.toContain("Replying to");
    expect(gist(sent)).toBe("ship it");
    expect(splitReply(sent).text).toBe("ship it");
  });

  test("a message still on its way draws its quote too", () => {
    const html = thread("c1", [{ key: "p1", text: `${replyBlock(ref)}and then deploy` }]);
    expect(html).toContain('data-reply-to="msg_01Ab"');
    expect(html).toContain("and then deploy");
    expect(html).not.toContain("[Replying to");
  });
});

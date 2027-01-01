import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import { ActiveBody } from "../src/web/components/workspace.active.body.tsx";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import { replyToPart } from "../src/web/components/selection.toolbar.tsx";
import { getFocusPick, setFocusPick } from "../src/web/lib/companion.focus.ts";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { ReplyButton, ReplyStrip } from "../src/web/components/workspace.reply.to.tsx";
import { dropCarried, getReply, gist, previewWords, sendWithReply, setReply, takeReply } from "../src/web/lib/chat.reply.ts";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { chatDraftKey, saveDraft } from "../src/web/lib/chat.draft.ts";
import { replyBlock, splitReply, type ReplyRef } from "../src/tasks/reply.line.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";

const stored = new Map<string, string>();
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeAll(() => {
  globalThis.localStorage = {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  } as Storage;
});
// Left in place it reaches the next file, where an empty store reads as a companion put away.
afterAll(() => {
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

const ref: ReplyRef = { id: "msg_01Ab", mine: false, at: "2026-12-25T14:03:00", text: "The build is green." };
const mdRef: ReplyRef = { ...ref, text: "## Yang berubah\n- **Klik nama perangkat** `utama`\n| Ukuran | Lama |\n| --- | --- |\n| 10 | 2m |\n```ts\n```" };
const noop = () => {};
const emptyBox = () => "";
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
    await sendWithReply("c1", "ship it", async (t) => { sent = t; during = getReply("c1"); return true; }, emptyBox);
    expect(sent).toBe(`${replyBlock(ref)}ship it`);
    expect(during).toBeNull();
    expect(getReply("c1")).toBeNull();
  });

  test("comes back when the send fails, unless another reply was picked meanwhile", async () => {
    setReply("c1", ref);
    await sendWithReply("c1", "ship it", async () => false, emptyBox);
    expect(getReply("c1")).toEqual(ref);
    const other = { ...ref, id: "u1", mine: true };
    await sendWithReply("c1", "ship it", async () => { setReply("c1", other); return false; }, emptyBox);
    expect(getReply("c1")).toEqual(other);
  });

  test("stays off other words standing in the box when the send fails", async () => {
    for (const send of [async () => false, async () => { throw new Error("offline"); }]) {
      setReply("c1", ref);
      await sendWithReply("c1", "ship it", send, () => "something else").catch(() => {});
      expect(getReply("c1")).toBeNull();
    }
  });

  test("after he left the chat, its kept draft says which words stand in the box", async () => {
    for (const [draft, back] of [["", ref], ["ship it", ref], ["something else", null]] as const) {
      stored.clear();
      saveDraft(chatDraftKey("c1"), draft, []);
      setReply("c1", ref);
      await sendWithReply("c1", "ship it", async () => false, () => null);
      expect(getReply("c1")).toEqual(back);
    }
  });

  test("comes back when the send rejects, and the rejection passes on", async () => {
    setReply("c1", ref);
    await expect(sendWithReply("c1", "ship it", async () => { throw new Error("offline"); }, emptyBox)).rejects.toThrow("offline");
    expect(getReply("c1")).toEqual(ref);
    const other = { ...ref, id: "u1", mine: true };
    await expect(sendWithReply("c1", "ship it", async () => { setReply("c1", other); throw new Error("offline"); }, emptyBox)).rejects.toThrow("offline");
    expect(getReply("c1")).toEqual(other);
  });

  test("trying a failed message again takes its reply along, so the next message has none", async () => {
    setReply("c1", ref);
    let failed = "";
    await sendWithReply("c1", "ship it", async (t) => { failed = t; return false; }, emptyBox);
    dropCarried("c1", failed);
    expect(getReply("c1")).toBeNull();
    const other = { ...ref, id: "u1", mine: true };
    setReply("c1", other);
    dropCarried("c1", failed);
    dropCarried("c1", undefined);
    expect(getReply("c1")).toEqual(other);
  });

  test("a message taken back into an empty box brings its own reply, over one picked since", () => {
    setReply("c1", { ...ref, id: "u1", mine: true });
    expect(takeReply("c1", `${replyBlock(ref)}ship it`, "")).toBe("ship it");
    expect(replyBlock(getReply("c1")!)).toBe(replyBlock(ref));
    expect(takeReply("c1", "plain words", " ")).toBe("plain words");
    expect(getReply("c1")).toBeNull();
  });

  test("mixed with words of his own, nothing goes as a reply unless both answer the same message", () => {
    const other = { ...ref, id: "u1", mine: true };
    for (const [pending, sent] of [[other, `${replyBlock(ref)}ship it`], [null, `${replyBlock(ref)}ship it`], [other, "ship it"]] as const) {
      setReply("c1", pending);
      expect(takeReply("c1", sent, "typed since")).toBe("ship it");
      expect(getReply("c1")).toBeNull();
    }
    setReply("c1", ref);
    takeReply("c1", `${replyBlock(ref)}ship it`, "typed since");
    expect(getReply("c1")).toEqual(ref);
  });

  test("a command goes as it is and the reply stays", async () => {
    setReply("c1", ref);
    let sent = "";
    await sendWithReply("c1", "/compact", async (t) => { sent = t; return true; }, emptyBox);
    expect(sent).toBe("/compact");
    expect(getReply("c1")).toEqual(ref);
  });

  test("editing a sent message puts the words back and the same reply pending", () => {
    for (const r of [ref, { ...ref, text: "word ".repeat(100) }, { ...ref, part: "green" }]) {
      const block = replyBlock(r);
      setReply("c1", null);
      expect(takeReply("c1", `${block}ship it`, "")).toBe("ship it");
      expect(replyBlock(getReply("c1")!)).toBe(block);
    }
  });
});

describe("retrying a failed message in the chat", () => {
  test("drops the pending copy of its reply before it goes out again", async () => {
    const restoreDom = installTinyDom();
    const box = tinyBox();
    const root = createRoot(box);
    try {
      setReply("c1", ref);
      const retried: (ReplyRef | null)[] = [];
      const failed = { key: "p1", text: `${replyBlock(ref)}ship it`, error: "offline" };
      const data = {
        s: { view: view(), approvals: [] }, act: { earlier, actions: {} }, scroll: { ref: { current: null }, atBottom: true, jump: noop, follow: noop },
        out: { pending: [failed], retry: () => retried.push(getReply("c1")), dismiss: noop }, locator: { clearNote: noop }, board: {},
        paths: {}, standing: false,readOnly: false, deviceNames: {}, hidePaths: false, setFill: noop, setStopped: noop, catching: {},
      };
      const facts = { startup: null, empty: false, central: false, turnRuns: false, cards: { approvals: [], requests: [] }, canSend: true };
      flushSync(() => root.render(<ActiveBody manager={{ id: "c1", transcriptPath: null, restarts: [] } as never} data={data as never} facts={facts as never} over={null} />));
      press(box, "Try again");
      expect(retried).toEqual([null]);
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
      restoreDom();
    }
  });
});

describe("preview words", () => {
  test("stay fast on a message of blank lines", () => {
    const at = performance.now();
    previewWords(`${"\n".repeat(2000)}words`);
    previewWords(`${" \n".repeat(2000)}|`);
    previewWords(" ".repeat(4000));
    expect(performance.now() - at).toBeLessThan(20);
    expect(previewWords(`${"\n".repeat(5000)}words`)).toBe("words");
  });

  test("a message of code only shows its first code line", () => {
    expect(previewWords("```ts\n\nconst a = 1;\nconst b = 2;\n```")).toBe("const a = 1;");
    expect(previewWords("Run:\n```\nbun test\n```")).toBe("Run:");
  });

  test("only a table loses its bars", () => {
    expect(previewWords("cat x | wc -l")).toBe("cat x | wc -l");
    expect(previewWords("a | b")).toBe("a | b");
    expect(previewWords("Name | Size\n--- | ---\nlog | 2m\n\nthen a | b")).toBe("Name Size log 2m then a | b");
    expect(previewWords("| one | two |")).toBe("one two");
  });
});

describe("on the page", () => {
  test("the Reply and Never mind buttons are 44 px on any touch screen, whatever its width", () => {
    expect(thread("c1")).toContain("[@media(hover:none)]:size-11");
    setReply("c1", ref);
    expect(renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />)).toContain("[@media(hover:none)]:size-11");
  });

  test("his messages and the manager's each get a Reply button, only where he can reply", () => {
    const html = thread("c1");
    expect(html).toContain('aria-label="Reply to: run the build"');
    expect(html).toContain('aria-label="Reply to: The build is green."');
    expect(thread()).not.toContain("Reply to:");
    // With a mouse: the button takes back its own 24 px and the flex gap, and its row reaches into the gap so it is not clipped.
    for (const cls of ["[@media(hover:hover)]:-mt-2", "[@media(hover:hover)]:-mb-6", "[@media(hover:hover)]:h-6!", "[@media(hover:hover)]:has-[[data-reply-button]]:pb-6"]) expect(html).toContain(cls);
  });

  test("under his message the buttons come before the line, so the line ends at the right edge", () => {
    const html = renderToStaticMarkup(<ReplyButton chat="c1" message={{ id: "u1", text: "run the build" }} mine line={<span>Read while it was working</span>} />);
    expect(html.indexOf('data-reply-button="again"')).toBeGreaterThan(-1);
    expect(html.indexOf("Read while it was working")).toBeGreaterThan(html.indexOf('data-reply-button="again"'));
    expect(html).not.toContain("flex-row-reverse");
  });

  describe("one line under his message", () => {
    const AT = Date.now() - 60_000;
    const ISO = new Date(AT).toISOString();
    const link = { state: "read" as const };
    const fates = [{ uuid: "u1", at: Date.now(), state: "unfiled" as const }];
    const show = (item: object, extra: object = {}) =>
      renderToStaticMarkup(<ChatThread view={emptyView()} earlier={{ items: [{ id: "u1", role: "user", ts: null, text: "do it", tools: [], ...item }], before: null, loading: false, error: null } as never} onLoadEarlier={noop}
        hasTranscript={false} pending={[]} onDismissPending={noop} running={false} chatId="c1" {...extra} />);
    /** What the line shows, its dots included, without what only a screen reader hears and the clipped last dot. */
    const line = (html: string) => {
      const from = html.slice(html.indexOf("-mr-3"));
      const inner = from.slice(from.indexOf(">") + 1, from.indexOf("</div>"));
      return inner.replace(/<span class="sr-only">[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "").replace(/·$/, "").replace(/·/g, " · ").replace(/ +/g, " ").trim();
    };

    test("time, state and answered mark stand in that order, once, after the buttons", () => {
      const html = show({ ts: ISO, link }, { fates });
      expect(line(html)).toMatch(/^\d\d:\d\d · 1m ago · Noted · Read while it was working$/);
      expect(html.match(/<time /g)).toHaveLength(1);
      expect(html.match(/-mr-3/g)).toHaveLength(1);
      expect(html.indexOf("-mr-3")).toBeGreaterThan(html.indexOf('data-reply-button="again"'));
    });

    test("a part alone has no dot beside it", () => {
      expect(line(show({ ts: ISO }))).toMatch(/^\d\d:\d\d · 1m ago$/);
      expect(line(show({ link }))).toBe("Read while it was working");
      expect(show({})).not.toContain("-mr-3");
    });

    test("a request's card comes after the line and says the state itself", () => {
      const card = { anchor: "u1", state: "working", row: { id: null, title: "Add login", steps: [], waiting: [], events: [] }, helpers: [] };
      const added = [...fates.map((f) => ({ ...f, task: 7 })), { uuid: "u0", at: 0, state: "working" as const, task: 7 }];
      const html = show({ ts: ISO }, { fates: added, cards: [{ ...card, anchor: "u0", row: { ...card.row, id: 7 } }] });
      expect(line(html)).toMatch(/^\d\d:\d\d · 1m ago$/);
      expect(html.indexOf("Add login")).toBeGreaterThan(html.indexOf("-mr-3"));
    });

    test("a message that cannot be replied to has the line without buttons", () => {
      const html = show({ ts: ISO, link }, { chatId: undefined });
      expect(line(html)).toContain("Read while it was working");
      expect(html).not.toContain('data-reply-button="');
    });

    test("a message still being sent has its time in the same place, as high as a confirmed one", () => {
      const html = show({}, { earlier, pending: [{ key: "p1", text: "do it", at: AT }] });
      expect(line(html)).toMatch(/^\d\d:\d\d · 1m ago$/);
      expect(html).toContain("min-h-6");
    });

    test("pictures without words have the line under them", () => {
      const png = { key: "k.png", mime: "image/png", size: 1 };
      const html = show({ ts: ISO, text: "", images: [png, { ...png, key: "l.png" }] });
      expect(line(html)).toMatch(/1m ago$/);
      expect(html.indexOf("-mr-3")).toBeGreaterThan(html.lastIndexOf("<img"));
    });
  });

  test("an answer's first icon starts at its text's edge on a phone and by finger, and its row is not clipped there", () => {
    const html = thread("c1");
    for (const cls of ["max-sm:-ml-3.5", "[@media(hover:none)]:-ml-3.5", "max-sm:px-3.5", "[@media(hover:none)]:px-3.5"]) expect(html).toContain(cls);
  });

  describe("under a finished answer", () => {
    const crew = { speaker: CLAUDE_SPEAKER, roster: ["coder"], onAsk: noop };
    const topics = [{ id: 1, name: "Login page", hue: 0 as const, steps: [], runs: [] }];
    const show = (events: object[], running = false) => {
      const shown = events.reduce<ReturnType<typeof emptyView>>((v, ev) => reduceView(v, ev as never), emptyView());
      return renderToStaticMarkup(<ChatThread view={shown} earlier={earlier} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running={running} chatId="c1" crew={crew} topics={topics} />);
    };
    const asked = { type: "user", uuid: "u1", text: "run the build" };
    const answer = { type: "message", msgId: "m1", text: "The build is green.", toolUses: [] };
    const answerRow = (html: string) => html.slice(html.indexOf('data-reply="m1"'));
    const count = (html: string, part: string) => html.split(part).length - 1;
    const once = (row: string) => {
      expect(count(row, 'data-reply-button="true"')).toBe(1);
      expect(count(row, 'data-reply-button="again"')).toBe(1);
    };
    const inOrder = (row: string) => {
      const at = ['aria-label="Copy reply"', 'aria-label="Ask a bot to follow up"', 'data-reply-button="true"', 'data-reply-button="again"'].map((s) => row.indexOf(s));
      expect(at).toEqual(at.toSorted((a, b) => a - b));
      expect(at[0]).toBeGreaterThan(-1);
    };

    test("Reply and Discuss again stand once, in the footer's row, at its size", () => {
      const row = answerRow(show([asked, answer]));
      once(row);
      inOrder(row);
      // Copy, Read aloud, Ask a bot, Reply and Discuss again: each 44 px on a touch screen of any width.
      const buttons = row.match(/<button[^>]*group-hover\/reply[^>]*>/g)!;
      expect(buttons).toHaveLength(5);
      for (const b of buttons) expect(b).toContain("[@media(hover:none)]:size-11");
      for (const hanging of ["-mt-2", "-mb-6", "h-6!"]) expect(row.replace(/has-\[\[data-reply-button\]\]:-mb-6/g, "")).not.toContain(hanging);
    });

    test("the Answering line stands alone below the row", () => {
      const end = { type: "turn_end", userMessageUuid: "u1", ok: true, links: { answers: [["m1", "u1"]], users: {} } };
      const row = answerRow(show([asked, { ...answer, text: "[T-1] The build is green." }, end]));
      once(row);
      inOrder(row);
      expect(row.indexOf("Answering: run the build")).toBeGreaterThan(row.indexOf('data-reply-button="again"'));
      // The line over an answer about no request names his message already, so it is not said again below.
      const named = answerRow(show([asked, answer, end]));
      expect(count(named, ">Answering: run the build<")).toBe(1);
      expect(named.indexOf("Answering: run the build")).toBeLessThan(named.indexOf("The build is green."));
    });

    test("an answer whose report block has the button gets none in the footer", () => {
      const html = show([asked, { ...answer, msgId: "m0", text: "Working.", toolUses: [{ id: "t1", name: "Bash", input: { command: "ls" } }] }, { ...answer, text: "## [T-1]\nLogin finished." }]);
      const row = answerRow(html);
      once(row); // the block's head
      expect(count(row, 'aria-label="Copy reply"')).toBe(1);
      expect(row.slice(row.indexOf('aria-label="Copy reply"'))).not.toContain("data-reply-button");
    });

    test("they hang below while the answer runs, and move into the row when it ends", () => {
      const running = answerRow(show([asked, answer], true));
      once(running);
      expect(running).not.toContain('aria-label="Copy reply"');
      expect(running).toContain("[@media(hover:hover)]:h-6!");
      const ended = answerRow(show([asked, answer]));
      once(ended);
      expect(ended).not.toContain("[@media(hover:hover)]:h-6!");
    });
  });

  test("a read-only device shows no strip, even for a reply kept from before", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ write: false })) as unknown as typeof fetch;
    try {
      await loadSession();
      setReply("c1", ref);
      expect(renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />)).toBe("");
    } finally {
      globalThis.fetch = real;
      resetSession();
    }
  });

  test("reply previews are plain words while the stored and sent quote keep markdown", async () => {
    expect(previewWords(mdRef.text)).toBe("Yang berubah Klik nama perangkat utama Ukuran Lama 10 2m");
    setReply("c1", mdRef);
    const strip = renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />);
    expect(strip).toContain("Yang berubah Klik nama perangkat utama Ukuran Lama 10 2m");
    for (const raw of ["##", "**", "`", "|", "---", "const secret"]) expect(strip).not.toContain(raw);
    const sent = `${replyBlock(mdRef)}ship it`;
    expect(sent).toContain("## Yang berubah");
    let delivered = "";
    await sendWithReply("c1", "ship it", async (t) => { delivered = t; return true; }, emptyBox);
    expect(delivered).toContain("## Yang berubah");
    const shown = renderToStaticMarkup(<SentText text={sent}>{(t) => <b>{t}</b>}</SentText>);
    expect(shown).toContain("Yang berubah Klik nama perangkat utama Ukuran Lama 10 2m");
    for (const raw of ["##", "**", "`", "|", "---", "const secret"]) expect(shown).not.toContain(raw);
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

  test("on a chat page the quote is a button to the message, named by its first words", () => {
    globalThis.location = { hash: "#/workspace?chat=c1" } as Location;
    try {
      const html = renderToStaticMarkup(<SentText text={`${replyBlock(ref)}ship it`}>{(t) => <b>{t}</b>}</SentText>);
      expect(html).toContain('<button type="button" data-reply-to="msg_01Ab"');
      expect(html).toContain('aria-label="Go to that message: The build is green."');
      const md = renderToStaticMarkup(<SentText text={`${replyBlock(mdRef)}ship it`}>{(t) => <b>{t}</b>}</SentText>);
      // The sent quote is cut after six lines, so the label ends in the cut's "…".
      expect(md).toContain('aria-label="Go to that message: Yang berubah Klik nama perangkat utama Ukuran Lama 10 2m');
    } finally {
      delete (globalThis as { location?: Location }).location;
    }
  });

  test("rows carry what a jump and a partial reply need", () => {
    const html = thread("c1");
    expect(html).toContain('data-reply="u1" data-mine="true"');
    expect(html).toContain('data-reply="m1"');
    expect(thread()).not.toContain("data-reply=");
  });

  test("a selection inside one message replies to that part and drops the pick; across messages it does neither", () => {
    const rowOf = (attrs: Record<string, string>) => ({ getAttribute: (n: string) => attrs[n] ?? null, hasAttribute: (n: string) => n in attrs });
    const inside = (row: unknown) => ({ parentElement: { closest: () => row } }) as unknown as Node;
    const theirs = rowOf({ "data-reply": "m1", "data-at": "2026-12-25T14:03:00" });
    const mine = rowOf({ "data-reply": "u1", "data-mine": "true" });
    setFocusPick({ ref: "task:T-7", role: "task", label: "Ship", route: "/workspace", from: "alt" });
    for (const ends of [[inside(theirs), inside(mine)], [inside(theirs), inside(null)], [null, null]]) expect(replyToPart("c1", "green", ends)).toBe(false);
    expect(getReply("c1")).toBeNull();
    expect(getFocusPick()).not.toBeNull();
    expect(replyToPart("c1", "green", [inside(theirs), inside(theirs)])).toBe(true);
    expect(getReply("c1")).toEqual({ id: "m1", mine: false, at: "2026-12-25T14:03:00", text: "green", part: "green" });
    expect(getFocusPick()).toBeNull();
    expect(replyBlock(getReply("c1")!)).toStartWith("[Replying to part of your message of 2026-12-25 14:03 (m1)]\n> green");
  });

  test("a message still on its way draws its quote too", () => {
    const html = thread("c1", [{ key: "p1", text: `${replyBlock(ref)}and then deploy` }]);
    expect(html).toContain('data-reply-to="msg_01Ab"');
    expect(html).toContain("and then deploy");
    expect(html).not.toContain("[Replying to");
  });
});

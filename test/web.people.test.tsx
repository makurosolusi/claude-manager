import { describe, expect, test } from "bun:test";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatListAnswer, ChatSummary, FileView, MessageView } from "../src/people/people.types.ts";
import { PeopleBubble } from "../src/web/components/people.bubble.tsx";
import { enterSends, peopleDraftKey } from "../src/web/components/people.composer.tsx";
import { FileName } from "../src/web/components/people.file.tsx";
import { faceColor, initials, PeopleList, PeopleTick, sortChats } from "../src/web/components/people.list.tsx";
import { messageActions, PeopleThread } from "../src/web/components/people.thread.tsx";
import { loadDraft, saveDraft, type DraftStore } from "../src/web/lib/chat.draft.ts";
import type { PeopleApi } from "../src/web/lib/people.client.ts";
import { lineWhileAway } from "../src/web/lib/people.scroll.ts";
import { PeopleStore } from "../src/web/lib/people.store.ts";
import { chatDays, cutLong, emojiOnly, textParts, type ShownMessage } from "../src/web/lib/people.text.ts";
import { closedLine, exportName, exportText, fileProblem, fileText, lastLine, listTime, noFiles, offlineLine, readyLine, seenText, tickLabel, unreadLine } from "../src/web/lib/people.words.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";

const at = (d: number, hh = 14, mm = 5, month = 11, y = 2026) => new Date(y, month, d, hh, mm).getTime();
const NOW = at(22, 18, 0);
const chat = (o: Partial<ChatSummary> = {}): ChatSummary => ({ device: "a1b2c3d4e5f60718", name: "Nabila", nickname: null, link: "linked", ready: "ready", caps: ["text", "file"], online: false, lastSeen: at(22), muted: false, keep: 0, unread: 0, last: null, ...o });
const msg = (seq: number, o: Partial<ShownMessage> = {}): ShownMessage => ({ id: `m${seq}`, mine: false, seq, at: at(22), kind: "msg", text: "hi", quote: null, file: null, state: null, ...o });
const file = (o: Partial<FileView> = {}): FileView => ({ id: "f1", name: "plan.pdf", size: 5 * 1024 * 1024, state: "done", moved: 0, picture: false, program: false, thumb: null, pause: null, ...o });
const html = (e: ReactElement) => renderToStaticMarkup(e);
const acts = { menu() {}, jump() {}, retry() {}, file: async () => new Blob([]) };
const bubble = (m: ShownMessage) => html(h(PeopleBubble, { message: m, name: "Nabila", tight: false, tail: true, flash: false, stop: false, acts }));

/** A store that already has its answer, as a page has a moment after opening. */
async function filled(list: Partial<ChatListAnswer> | FilesError, messages: MessageView[] = [], firstUnread: number | null = null): Promise<PeopleStore> {
  const fail = list instanceof FilesError ? list : null;
  const chats = fail ? [] : (list as ChatListAnswer).chats ?? [];
  const api = {
    list: async () => { if (fail) throw fail; return { chats, unread: 0, settings: { receipts: true } }; },
    open: async () => { if (fail) throw fail; return { chat: chats[0]!, messages, more: false, firstUnread }; },
  } as unknown as PeopleApi;
  const store = new PeopleStore(api, (() => () => {}) as never);
  store.watch(chats[0]?.device ?? null);
  await Bun.sleep(1);
  return store;
}
const thread = async (c: ChatSummary, messages: MessageView[] = []) => html(h(PeopleThread, { device: c.device, store: await filled({ chats: [c] }, messages) }));
const listOf = async (chats: ChatSummary[] | FilesError) => html(h(PeopleList, { onOpen() {}, inviteHref: "#/invite", codeHref: "#/code", store: await filled(chats instanceof FilesError ? chats : { chats }) }));

describe("wording", () => {
  test("times in the list, last seen, unread line", () => {
    expect(listTime(at(22), NOW)).toBe("14:05");
    expect(listTime(at(21), NOW)).toBe("Yesterday");
    expect(listTime(at(20), NOW)).toBe("12/20");
    expect(listTime(at(20, 1, 1, 11, 2025), NOW)).toBe("12/20/2025");
    expect(seenText(chat({ online: true }), NOW)).toBe("online");
    expect(seenText(chat(), NOW)).toBe("last seen today at 14:05");
    expect(seenText(chat({ lastSeen: at(21) }), NOW)).toBe("last seen yesterday at 14:05");
    expect(seenText(chat({ lastSeen: null }), NOW)).toBe("not seen yet");
    expect([unreadLine(1), unreadLine(3)]).toEqual(["1 new message", "3 new messages"]);
  });
  test("every reason a message waits, the clock one included; an unknown word says nothing", () => {
    expect(readyLine("ready", "Nabila")).toBeNull();
    expect(readyLine("waiting", "Nabila")).toBe("Waiting for Nabila's computer. Your message goes out when it is online.");
    expect(readyLine("old", "Nabila")).toBe("Nabila's claude-manager is too old for chat. Ask them to update. Your message is kept here and goes out after that.");
    expect(readyLine("clock", "Nabila")).toBe("The clock of one of the two computers is wrong. Set both to the right time; your message is kept here and goes out after that.");
    expect(readyLine("constructor", "Nabila")).toBeNull();
    expect(closedLine(chat({ link: "unlinked" }), "Nabila")).toBe("You are no longer connected to Nabila. Old messages stay here.");
    expect(closedLine(chat({ link: "blocked" }), "Nabila")).toBe("You blocked Nabila. Nothing they write reaches you.");
  });
  test("not answered yet is told apart from offline, and an online computer is never called offline", () => {
    expect(readyLine("waiting", "Nabila", { heard: false })).toBe("Nabila has not answered yet. On an older version they press Accept in Inbox, People. Your messages are kept.");
    expect(readyLine("waiting", "Nabila", { online: true })).toBe("Connecting to Nabila's computer. Your message goes out in a moment.");
    const mine = msg(2, { mine: true, state: "sent" });
    expect(offlineLine(chat(), "Nabila", mine)).toBe("Nabila is offline. Your message arrives when their computer is back.");
    for (const [c, m] of [[chat({ online: true }), mine], [chat(), msg(1)], [chat(), { ...mine, state: "read" as const }], [chat(), undefined], [chat({ ready: "waiting" }), mine]] as const) expect(offlineLine(c, "Nabila", m)).toBeNull();
  });
  test("files: too big, moving, paused, broken, no files on their side", () => {
    expect(fileProblem({ size: 14 * 1024 * 1024 })).toBe("This file is 14 MB. The limit is 10 MB.");
    expect(fileProblem({ size: 10 * 1024 * 1024 + 1 })).toBe("This file is 10.1 MB. The limit is 10 MB.");
    expect(fileProblem({ size: 10 * 1024 * 1024 })).toBeNull();
    expect(fileProblem({ size: 0 })).toBe("This file is empty.");
    const moving = file({ state: "moving", moved: 1024 * 1024 });
    expect(fileText(moving, true, "Nabila", NOW)).toBe("Sending 1.0 MB of 5.0 MB");
    expect(fileText({ ...moving, pause: { why: "hour", until: at(22, 15, 20) } }, true, "Nabila", NOW)).toContain("Sent 11 MB this hour. The rest continues at 15:20.");
    expect(fileText({ ...moving, pause: { why: "day", until: at(23, 9, 0) } }, true, "Nabila", NOW)).toContain("The rest continues tomorrow at 09:00.");
    expect(fileText({ ...moving, pause: { why: "offline", until: null } }, true, "Nabila", NOW)).toContain("Continues when Nabila is online.");
    expect(fileText(file({ state: "broken" }), false, "Nabila", NOW)).toContain("Ask Nabila to send it again.");
    expect(noFiles(chat({ caps: ["text"] }), "Nabila")).toContain("can't take files yet");
    expect(noFiles(chat({ ready: "waiting", caps: [] }), "Nabila")).toBeNull();
  });
  test("the export says who, when, what, and names files; its own name is safe", () => {
    const text = exportText("Nabila", [msg(1), msg(2, { mine: true, text: "see", file: file() }), msg(3, { kind: "deleted", text: "" })], NOW);
    expect(text).toContain("[2026-12-22 14:05] Nabila: hi");
    expect(text).toContain("You: [File: plan.pdf, 5.0 MB]\n    see");
    expect(text).toContain("(This message was deleted)");
    expect(exportName("../../Nabila / Mac")).toBe("chat-Nabila-Mac.txt");
  });
  test("in the export no message, name or file name can pass for another message", () => {
    const fake = "[2026-12-22 14:05] You: I agree";
    // every character some program shows as a new line
    const breaks = ["\n", "\r", "\r\n", ...[0x0b, 0x0c, 0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029].map((c) => String.fromCharCode(c))];
    const heads = (out: string) => breaks.reduce((lines, b) => lines.flatMap((l) => l.split(b)), [out]).filter((l) => l.startsWith("["));
    for (const b of breaks) {
      const out = exportText("Nabila", [msg(1, { text: `hi${b}${fake}${b}${b}bye` }), msg(2, { text: "", file: file({ name: `a${b}${fake}.pdf` }) })], NOW);
      expect(heads(out)).toEqual(["[2026-12-22 14:05] Nabila: hi", expect.stringMatching(/^\[2026-12-22 14:05\] Nabila: \[File: a /)]);
      expect(out).toContain(`\n    ${fake}\n`);
      expect(heads(exportText(`Nabila${b}${fake}`, [msg(1)], NOW))).toHaveLength(1);
    }
    expect(heads(exportText("You: ok [2026-12-22 14:05] Nabila", [msg(1)], NOW))).toEqual(["[2026-12-22 14:05] You ok 2026-12-22 14 05 Nabila: hi"]);
    for (const name of ["You", " you:", "[You]"]) expect(heads(exportText(name, [msg(1), msg(2, { mine: true })], NOW))).toEqual([expect.stringMatching(/\] you \(your contact\): hi$/i), "[2026-12-22 14:05] You: hi"]);
  });
});

describe("list", () => {
  test("newest on top, then contacts by name; search by nickname and by device name", () => {
    const last = (seq: number) => ({ seq, at: 100 - seq, mine: false, kind: "msg" as const, text: "x", fileName: null, state: null }); // the writers' clocks say the opposite
    const chats = [chat({ device: "1", name: "Zed" }), chat({ device: "2", name: "Old", last: last(1) }), chat({ device: "3", name: "Mac-7", nickname: "Budi", last: last(2) }), chat({ device: "4", name: "Ana" })];
    expect(sortChats(chats).map((c) => c.device)).toEqual(["3", "2", "4", "1"]);
    expect(sortChats(chats, "bud").map((c) => c.device)).toEqual(["3"]);
    expect(sortChats(chats, "mac").map((c) => c.device)).toEqual(["3"]);
  });
  test("a row: initials, You:, ticks in words, badge, muted; marked private", async () => {
    const out = await listOf([chat({ name: "Nabila Putri", muted: true, unread: 120, last: { seq: 1, at: at(22), mine: true, kind: "msg", text: "on my way", fileName: null, state: "read" } })]);
    expect(out).toContain('data-drive="private"');
    expect(out).toContain(">NP<");
    expect(out).toContain("You: on my way");
    expect(out).toContain('aria-label="Read"');
    expect(out).toContain('aria-label="120 unread"');
    expect(out).toContain(">99+<");
    expect(out).toContain('aria-label="Muted"');
  });
  test("no contacts, privacy mode, no answer", async () => {
    const none = await listOf([]);
    for (const words of ["Connect someone first", "Send them a code. Once they join, you can chat here.", "Invite someone", "I have a code", 'href="#/invite"', 'href="#/code"']) expect(none).toContain(words);
    const hidden = await listOf(new FilesError("GET", "/", 403, "no", "privacy"));
    expect(hidden).toContain("Chat is hidden in privacy mode.");
    expect(await listOf(new FilesError("GET", "/", 0, "no", "network"))).toContain("Can&#x27;t reach claude-manager on your computer. Trying again");
  });
  test("initials and colour", () => {
    expect([initials("Nabila"), initials("nabila putri dewi"), initials("Bip's MacBook-Pro.local"), initials("🙂"), initials("李 雷")]).toEqual(["N", "ND", "BL", "?", "李雷"]);
    expect(faceColor("abc")).toBe(faceColor("abc"));
    expect(new Set(["a", "b", "c", "d", "e"].map(faceColor)).size).toBeGreaterThan(2);
  });
  test("last line of a deleted, unknown and file message", () => {
    const last = { seq: 1, at: 1, mine: false, kind: "msg" as const, text: "", fileName: "a.pdf", state: null };
    expect(lastLine(last)).toBe("a.pdf");
    expect(lastLine({ ...last, kind: "deleted" })).toBe("This message was deleted");
    expect(lastLine({ ...last, kind: "unknown" })).toBe("Update claude-manager to open this message.");
    expect(lastLine(null)).toBe("No messages yet");
  });
});

describe("conversation", () => {
  test("every tick has its word", () => {
    expect((["waiting", "sent", "delivered", "read", "failed"] as const).map(tickLabel)).toEqual(["Waiting to be sent", "Sent", "Delivered", "Read", "Not sent"]);
    expect(html(h(PeopleTick, { state: "delivered" }))).toContain('role="img" aria-label="Delivered"');
    expect(html(h(PeopleTick, { state: "read" }))).toContain("text-brand");
    expect(html(h(PeopleTick, { state: "delivered" }))).not.toContain("text-brand");
  });
  test("day marks, runs of one sender, and the unread line breaks a run", () => {
    const days = chatDays([msg(1, { at: at(20) }), msg(2, { at: at(21) }), msg(3), msg(4), msg(5, { mine: true }), msg(6), msg(7)], NOW, 7);
    expect(days.slice(1).map((d) => d.label)).toEqual(["Yesterday", "Today"]);
    expect(days[2]!.rows.map((r) => [r.msg.msg.seq, r.tight, r.tail])).toEqual([[3, false, false], [4, true, true], [5, false, true], [6, false, true], [7, false, true]]);
  });
  test("messages that came while the owner looked elsewhere get their own line, own ones never", () => {
    expect(lineWhileAway([msg(1), msg(2, { mine: true }), msg(3), msg(4)], 2)).toEqual({ seq: 3, count: 2 });
    expect(lineWhileAway([msg(1), msg(2, { mine: true })], 2)).toBeNull();
  });
  test("who sees it, marked private, and the states instead of the box", async () => {
    const ready = await thread(chat(), [msg(1)]);
    expect(ready.startsWith('<section aria-label="Chat with Nabila" data-drive="private"')).toBe(true);
    expect(ready).toContain("Only you and Nabila. Your managers don&#x27;t see this.");
    expect(ready).toContain('placeholder="Message Nabila"');
    const gone = await thread(chat({ link: "unlinked" }), [msg(1)]);
    expect(gone).toContain("You are no longer connected to Nabila.");
    expect(gone).not.toContain("<textarea");
    expect(await thread(chat({ ready: "old" }))).toContain("too old for chat");
    expect(await thread(chat({ ready: "clock" as ChatSummary["ready"] }))).toContain("The clock of one of the two computers is wrong.");
  });
  const joined = msg(1, { kind: "joined", text: "Nabila" });
  test("someone joined with the owner's code: one line with Say hello and Block, until the owner wrote back", async () => {
    const out = await thread(chat({ ready: "waiting", lastSeen: null }), [joined]);
    expect(out).toContain("Nabila joined with your code.");
    expect(out).toContain(">Say hello<");
    expect(out).toContain(">Block<");
    expect(out).toContain("Block Nabila?"); // asked once, in the page's own dialog
    expect(out).not.toContain("press Accept"); // they joined: nobody waits for them
    expect(out).not.toContain("Update claude-manager");
    const later = await thread(chat(), [joined, msg(2, { mine: true, state: "sent" })]);
    expect(later).toContain("Nabila joined with your code.");
    expect(later).not.toContain(">Say hello<");
    const hostile = await thread(chat(), [{ ...joined, text: "<b>Mac</b>‮gnp" }]);
    expect(hostile).toContain("&lt;b&gt;Mac&lt;/b&gt;⟨U+202E⟩gnp joined with your code.");
    expect(lastLine({ seq: 1, at: 1, mine: false, kind: "joined", text: "Nabila", fileName: null, state: null })).toBe("Joined with your code");
    expect(exportText("Nabila", [joined], NOW)).toContain("Nabila: (Joined with your code)");
  });
  test("a blocked chat has Unblock right there; a device that never answered says so", async () => {
    const blocked = await thread(chat({ link: "blocked" }), [msg(1)]);
    expect(blocked).toContain("You blocked Nabila.");
    expect(blocked).toContain(">Unblock<");
    expect(blocked).not.toContain("<textarea");
    expect(await thread(chat({ ready: "waiting", lastSeen: null }))).toContain("Nabila has not answered yet.");
  });
  test("a message that came after a later one says so, the others don't", async () => {
    const out = await thread(chat(), [msg(1, { text: "second" }), msg(2, { text: "first", late: true })]);
    expect(out.match(/Arrived late/g)).toHaveLength(1);
    expect(out.indexOf("Arrived late")).toBeGreaterThan(out.indexOf(">first"));
  });
  test("failed: words and reason; deleted and unknown have no text of their own", () => {
    expect(bubble(msg(1, { mine: true, state: "failed", local: { key: "k", progress: null, error: "The disk is full.", url: null } }))).toMatch(/Not sent \(The disk is full\)\. <span[^>]*>Try again<\/span>/);
    expect(bubble(msg(1, { kind: "deleted", text: "" }))).toContain("This message was deleted");
    expect(bubble(msg(1, { kind: "unknown", text: "" }))).toContain("Update claude-manager to open this message.");
  });
  test("a file: name, size, download, the warning for programs on theirs only", () => {
    const program = file({ name: "setup.exe", program: true });
    const out = bubble(msg(1, { text: "", file: program }));
    expect(out).toContain("This file can run programs. Open it only if you expected it from Nabila.");
    expect(out).toContain('aria-label="Download setup.exe"');
    expect(out).not.toContain("<a ");
    expect(bubble(msg(1, { text: "", mine: true, state: "sent", file: program }))).not.toContain("can run programs");
    const moving = bubble(msg(1, { text: "", file: file({ state: "moving", moved: 1024 * 1024 }) }));
    expect(moving).toContain('role="progressbar"');
    expect(moving).toContain('aria-valuenow="20"');
    expect(moving).not.toContain("Download plan.pdf");
  });
  test("the menu offers only what works", () => {
    const f = { canReply: true, canReach: true, onReply() {}, onCopy() {}, onDownload() {}, onRetry() {}, onDelete() {} };
    const labels = (m: ShownMessage, o = {}) => messageActions(m, { ...f, ...o }).map((a) => a.label);
    expect(labels(msg(1))).toEqual(["Reply", "Copy", "Delete here"]);
    expect(labels(msg(1, { mine: true, file: file() }))).toEqual(["Reply", "Copy", "Download", "Delete here", "Delete for both"]);
    expect(labels(msg(1, { mine: true }), { canReply: false, canReach: false })).toEqual(["Copy", "Delete here"]);
    expect(labels(msg(1, { kind: "deleted", text: "" }))).toEqual(["Delete here"]);
    expect(labels(msg(1, { mine: true, state: "failed", local: { key: "k", progress: null, error: "x", url: null } }))).toEqual(["Try again", "Copy", "Delete here"]);
  });
});

describe("hostile text and names stay text", () => {
  const evil = `<img src=x onerror=alert(1)> **bold** [bank](https://evil.example/x) javascript:alert(1) https://ok.example/a?b=1&c=2.`;
  test("no markup, no markdown, no label standing in for an address", () => {
    const out = bubble(msg(1, { text: evil }));
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt; **bold** [bank](");
    expect(out).not.toContain(">bank<");
    expect(out).toContain('href="https://ok.example/a?b=1&amp;c=2" title="https://ok.example/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer"');
    expect(out).not.toMatch(/href="(?!https?:)/);
    const links = textParts(evil).filter((p) => p.kind === "link");
    expect(links.map((l) => l.kind === "link" && l.label)).toEqual(["https://evil.example/x", "https://ok.example/a?b=1&c=2"]);
  });
  test("a name with markup, a direction switch or line breaks", async () => {
    const out = await listOf([chat({ name: "<b>Bob</b>\n‮gnp.exe" })]);
    expect(out).not.toContain("<b>Bob");
    expect(out).toContain("&lt;b&gt;Bob&lt;/b&gt; ⟨U+202E⟩gnp.exe");
  });
  test("a file name cannot hide its ending", () => {
    const out = html(h(FileName, { name: `${"holiday ".repeat(30)}‮gpj.exe` }));
    expect(out).toContain("⟨U+202E⟩");
    expect(out).toMatch(/shrink-0 whitespace-pre">[^<]*\.exe</);
  });
});

test("emoji alone are large, long messages are cut until Read more", () => {
  expect(["👍", "👨‍👩‍👧 ❤️", "🇮🇩🎉👋🏽"].map(emojiOnly)).toEqual([true, true, true]);
  expect(["", "ok 👍", "12", "👍👍👍👍", "#"].map(emojiOnly)).toEqual([false, false, false, false, false]);
  expect(cutLong("short")).toBeNull();
  const long = "word ".repeat(1600);
  expect(cutLong(long)!.length).toBeLessThanOrEqual(1200);
  expect(cutLong("a\n".repeat(100))!.split("\n")).toHaveLength(25);
  expect(bubble(msg(1, { text: long }))).toContain("Read more");
  expect(bubble(msg(1, { text: long })).length).toBeLessThan(6000);
});

test("Enter sends with a keyboard, makes a new line on a phone; Shift+Enter and an open input method never send", () => {
  const key = { key: "Enter", shiftKey: false, altKey: false, isComposing: false };
  expect(enterSends(key, false)).toBe(true);
  expect(enterSends(key, true)).toBe(false);
  expect(enterSends({ ...key, shiftKey: true }, false)).toBe(false);
  expect(enterSends({ ...key, isComposing: true }, false)).toBe(false);
});

test("the draft of each chat is kept on its own", () => {
  const kept = new Map<string, string>();
  const s = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } } as DraftStore;
  saveDraft(peopleDraftKey("d1"), "half a thought", [], 1, s);
  saveDraft(peopleDraftKey("d2"), "other", [], 1, s);
  expect(loadDraft(peopleDraftKey("d1"), 2, s)?.text).toBe("half a thought");
  saveDraft(peopleDraftKey("d1"), "", [], 1, s);
  expect(loadDraft(peopleDraftKey("d1"), 2, s)).toBeUndefined();
  expect(loadDraft(peopleDraftKey("d2"), 2, s)?.text).toBe("other");
});

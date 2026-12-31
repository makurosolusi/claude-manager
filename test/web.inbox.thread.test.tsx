import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InboxRequest, RequestAnswer, type InboxRequestProps } from "../src/web/components/inbox.request.tsx";
import { AUTO_TURN_LIMIT } from "../src/peers/peers.chat.types.ts";
import { LOOP_STOP } from "../src/web/lib/inbox.thread.view.ts";
import { ThreadComposer } from "../src/web/components/inbox.composer.tsx";
import {
  InboxThread, LINE, orphanThread, ThreadBody, ThreadHeader, threadOff, threadParts,
  type ThreadBodyProps, type ThreadData, type ThreadMessageView, type ThreadMeta,
} from "../src/web/components/inbox.thread.tsx";
import { fileLine } from "../src/web/components/peers.chat.file.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import {
  decide, findManager, mustRead, oneAtATime, outcomeText, PHONE_LINE_HINT,revealHidden, stateLine, switchesOff, type Act, type LineFacts, type WaitingItem,
} from "../src/web/lib/inbox.thread.view.ts";
import type { MessageReview, MessageSettings, ReviewItem } from "../src/web/lib/messages.client.ts";
import type { PeerContact } from "../src/web/lib/peers.client.ts";

// test-only fixtures: invented people and devices
const NOW = Date.parse("2026-12-22T12:00:00Z");
const LATER = new Date(2026, 11, 23, 14, 5).getTime();
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const review = (over: Partial<MessageReview> = {}): MessageReview => ({ id: "THEM:1", state: "waiting", ask: "fix the login page", expiresAt: NOW + 1e6, ...over });
const plain = review({ state: "direct", ask: null });
const msg = (over: Partial<ThreadMessageView> = {}): ThreadMessageView => ({
  id: "1", at: NOW - 60_000, mine: false, text: "Can you fix the login page?", read: true, label: "rusa", who: { name: "Rusa", animal: "rusa", device: "Nabila", project: null }, review: null, ...over,
});
const ours = (over: Partial<ThreadMessageView> = {}) => msg({ id: "2", mine: true, text: "hi", who: { name: "Baru", animal: null, device: "mine", project: null }, ...over });
const byHand = (over: Partial<ThreadMessageView> = {}) => ours({ who: { name: "You", animal: null, device: "mine", project: null }, ...over });
const data = (messages: ThreadMessageView[], paused = false): ThreadData => ({
  thread: { id: "T1", title: "", paused, members: [{ handle: "ME/web", label: "baru" }, { handle: "THEM/rusa", label: "rusa" }] }, messages,
});
const settings: MessageSettings = { talk: true, stopAll: false, expiryDays: 7, managersOff: [], devicesOff: [], direct: true };
const contact = (over: Partial<PeerContact> = {}): PeerContact => ({ deviceId: "THEM", tag: "TH", name: "Nabila", trust: "contact", blocked: false, lastSeen: NOW - 300_000, online: false, projects: [], state: "active", perms: { directory: true, call: true, projects: null }, via: null, direct: true, ...over });
const meta = (over: { contact?: Partial<PeerContact>; settings?: Partial<MessageSettings>; waiting?: WaitingItem[] } = {}): ThreadMeta => ({
  overview: {
    me: { deviceId: "ME", tag: "ME", name: "mine", hidden: [], projects: [{ project: "web", managers: [{ handle: "ME/web", address: "a", label: "web", name: null, call: "baru", status: "waiting", task: null }] }] },
    contacts: [contact(over.contact)], invites: [], linking: [],
  },
  thread: { id: "T1", title: "", members: 2, paused: false, unread: 0, kind: "friend", people: [{ name: "Rusa", animal: "rusa", device: "Nabila", project: null }], desk: null },
  settings: { ...settings, ...over.settings }, waiting: over.waiting ?? [],
});
const body = (messages: ThreadMessageView[], over: Partial<ThreadBodyProps> = {}) => html(createElement(ThreadBody, {
  data: data(messages), meta: meta(), now: NOW, phone: false, busy: null, notes: {}, redirected: {}, older: false, onOlder: () => {}, onDecide: () => {}, onLine: () => {}, ...over,
}));
const header = (over: { meta?: ThreadMeta; data?: ThreadData; phone?: boolean } = {}) => html(createElement(ThreadHeader, {
  data: over.data ?? data([msg()]), meta: over.meta ?? meta(), now: NOW, phone: over.phone ?? false, busy: false, onBack: () => {}, onMute: () => {}, onNewTopic: () => {}, onBlock: () => {},
}));
const card = (over: Partial<InboxRequestProps> = {}) => html(createElement(InboxRequest, {
  review: review(), from: "Rusa", text: "Can you fix the login page?", manager: { handle: "ME/web", name: "Baru", status: "waiting" },
  choices: [{ handle: "ME/api", label: "kambing@api" }], busy: false, onDecide: () => {}, ...over,
}));
const disabled = (out: string, label: string) => new RegExp(`<button[^>]*\\sdisabled=""[^>]*>${label}</button>`).test(out);
const OLD_WORDS = ["Send to", "Yes, let", "wrote to Baru", "Message only", "Goes straight", "utomatic replies", 'role="switch"', "asks for work"];
/** Nothing under the bubbles: no line, no button, no card. */
const CARD = 'data-companion-row="never"';
const silent = (out: string) => { for (const s of ["<button", '<p role="status"', CARD]) expect(out).not.toContain(s); };

describe("hidden characters", () => {
  test("direction overrides, zero width, tags and controls are written out", () => {
    const r = revealHidden("run ‮fdp.exe​ now\u{E0041}\x07");
    expect(r).toEqual({ text: "run ⟨U+202E⟩fdp.exe⟨U+200B⟩ now⟨U+E0041⟩⟨U+0007⟩", hidden: true });
  });
  test("ordinary text, line breaks and emoji stay as they are", () => {
    const text = "halo 👨‍👩‍👧 ❤️ 👍🏽\n\tمرحبا";
    expect(revealHidden(text)).toEqual({ text, hidden: false });
  });
  test("a joiner outside an emoji is shown", () => expect(revealHidden("a‍b").text).toBe("a⟨U+200D⟩b"));
  test("the request, the bubble and file names show them", () => {
    expect(body([msg({ text: "delete ‮txt.all", review: review({ ask: "del‮ete" }) })])).toContain("Rusa asks: del⟨U+202E⟩ete");
    expect(body([msg({ text: "a​b" })])).toContain("a⟨U+200B⟩b");
    expect(fileLine({ name: "gpj‮.md", size: 10 })).toStartWith("gpj⟨U+202E⟩.md");
  });
});

describe("a request for work", () => {
  test("is one sentence with Do it and Decline; everything else is behind ⋯", () => {
    const out = body([msg({ review: review() })]);
    expect(out).toContain(">Rusa asks: fix the login page</p>");
    const before = out.slice(out.indexOf(CARD), out.indexOf('aria-label="More answers"'));
    expect([...before.matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["Do it", "Decline"]);
    for (const s of ["Another manager…", ">Block<"]) {
      expect(before).not.toContain(s);
      expect(out).toContain(s);
    }
    for (const s of OLD_WORDS) expect(out).not.toContain(s);
  });
  test("friend text is never a link, image or HTML", () => {
    const out = body([msg({ text: '[x](https://evil.example) <img src="https://evil.example/a.png">', review: review() })]);
    expect(out).not.toMatch(/<(a|img)[\s>]/);
  });
  test("buttons are off while a decision runs; without the words there is only Decline", () => {
    for (const label of ["Do it", "Decline","Another manager…"]) expect(disabled(card({ busy: true }), label)).toBe(true);
    const out = card({ text: null });
    expect(out).not.toContain(">Do it<");
    expect(out).not.toContain("Read it all");
    expect(disabled(out, "Another manager…")).toBe(true);
    expect(out).toContain("not stored on this device");
  });
  test("with its manager gone there is no Do it, only another manager", () => {
    const out = card({ manager: null });
    expect(out).not.toContain(">Do it<");
    expect(out).toContain("not here any more");
    expect(disabled(out, "Another manager…")).toBe(false);
  });
  test("then it says how it ended, in one line and with no button", () => {
    const cases = { forwarded: "Baru is on it.", redirected: "Baru is on it.", rejected: "You declined.", expired: "Expired. Nothing ran." } as const;
    for (const [state, text] of Object.entries(cases)) {
      const out = card({ review: review({ state: state as MessageReview["state"] }) });
      expect(out).toContain(`>${text}<`);
      expect(out).not.toContain("<button");
    }
    expect(body([msg({ review: review({ state: "redirected" }) })])).toContain("Another manager is on it.");
    expect(body([msg({ review: review({ state: "redirected" }) })], { redirected: { "THEM:1": "ME/web" } })).toContain("Baru is on it.");
    const none = card({ review: review({ state: "forwarded" }), note: "Baru isn't running here, so nothing has started yet." });
    expect(none).toContain("nothing has started yet");
    expect(none).not.toContain("is on it");
  });
  test("held back, answered or read without a word: nothing", () => {
    expect(outcomeText(review({ state: "limited" }), "Baru")).toBeNull();
    for (const state of ["limited", "direct"] as const) expect(card({ review: review({ state, ask: null }) })).toBe("");
    expect(card({ review: review({ ask: null }) })).toBe(""); // waits, but asks for nothing
  });
});

describe("Do it covers what he saw", () => {
  const bold = (text: string) => card({ text });
  const mustOpen = (out: string) => {
    expect(out).toContain(">Read it all<");
    expect(out).not.toContain(">Do it<");
    expect(out).toContain(">Decline<"); // a no needs no reading
  };
  test("a plain message is one press, with nothing to open", () => {
    for (const text of ["Can you fix the login page?", "**run** the `tests`\n- one\n- two", `${"word ".repeat(99)}`]) {
      expect(bold(text)).toContain(">Do it<");
      expect(bold(text)).not.toContain("Read it all");
    }
  });
  test("long, many lines, a file, hidden characters and markdown that can hide words are opened first", () => {
    for (const text of ["word ".repeat(200) + "THE-END", "a\n".repeat(12), "delete ‮txt.all", "ok <!-- rm -rf -->", "[ok](https://evil.example)", "ok\n[1]: rm", "```sh rm everything\nok\n```", "|a|\n|-|\n|b|rm|"]) mustOpen(bold(text));
    const file = { name: "plan.md", type: "text/markdown", size: 3000, sha256: "a".repeat(64) };
    mustOpen(card({ file }));
    expect(card({ file })).toContain("Attached: plan.md · 3 KB. The manager doesn&#x27;t get the file.");
  });
  test("opened: the raw words in full, then Do it", () => {
    const show = (text: string) => html(createElement(RequestAnswer, { from: "Rusa", text, able: true, unread: false, opened: true, busy: false, onRead: () => {}, onDecide: () => {} }));
    const out = show("**run** `x` <!-- a -->​" + "word ".repeat(300) + "THE-END");
    expect(out).toContain("**run** `x` &lt;!-- a --&gt;⟨U+200B⟩word");
    expect(out).toContain("THE-END</blockquote>");
    expect(out).toContain("Hidden characters found");
    expect(out).toContain(">Do it<");
    expect(show("")).toContain("No text, only a file.");
  });
  test("the pop-up draws the words raw and cuts after three lines, so there only length counts", () => {
    expect([mustRead("a <b>", null, "card"), mustRead("x".repeat(101), null, "card"), mustRead("a\nb\nc\nd", null, "card"), mustRead("a", {}, "card")]).toEqual([false, true, true, true]);
  });
});

describe("deciding", () => {
  const refuse = (message: string): Act => async () => { throw new ApiWriteError("POST", "/api/peers/forward", 409, message, "conflict"); };
  const d = { action: "forward" as const, id: "THEM:1", manager: "Baru" };
  test("Do it and No are one call each: the server tells the friend about a No, so the page doesn't say it again", async () => {
    const calls: string[] = [];
    const act: Act = async (a, id, to) => { calls.push(`${a} ${id} ${to ?? ""}`.trim()); return { delivered: true }; };
    expect(await decide(act, d)).toBeNull();
    expect(await decide(act, { ...d, action: "reject" })).toBeNull();
    expect(calls).toEqual(["forward THEM:1", "reject THEM:1"]);
  });
  test("on a paired phone Do it, No and Block work; giving it to another manager is not offered", () => {
    const out = body([msg({ review: review() })], { phone: true });
    for (const label of ["Do it", "Decline", "Block"]) expect([label, out.includes(`>${label}</button>`), disabled(out, label)]).toEqual([label, true, false]);
    expect(out).not.toContain("Another manager");
    expect(body([msg({ review: review() })])).toContain("Another manager");
  });
  test("decided, expired, not running and failures are said in plain words", async () => {
    expect(await decide(refuse("ABCD/1 was already forwarded"), d)).toBe("This was already decided.");
    expect(await decide(refuse("ABCD/1 was decided meanwhile"), d)).toBe("This was already decided.");
    expect(await decide(refuse("ABCD/1 was already expired"), d)).toContain("already expired");
    expect(await decide(async () => ({ delivered: false }), d)).toContain("Baru isn't running here");
    expect(await decide(async () => ({ delivered: false }), { ...d, action: "message" })).toContain("has not read the message yet");
    expect(await decide(refuse("the relay is away"), d)).toContain("say yes");
  });
  test("a second click while the first runs does nothing", async () => {
    const once = oneAtATime();
    let runs = 0;
    const gate = Promise.withResolvers<void>();
    const job = async () => { runs++; await gate.promise; };
    const first = once(job);
    await once(job);
    gate.resolve();
    await first;
    await once(async () => { runs++; });
    expect(runs).toBe(2);
  });
});

describe("the one line that says what is going on", () => {
  const says = (over: Partial<ThreadMessageView>, m?: ThreadMeta) => body([msg({ review: plain, ...over })], m ? { meta: m } : {});
  const facts = (over: Partial<LineFacts>): LineFacts => ({ manager: "Baru", other: "Rusa", device: "Nabila", stopAll: false, off: false, paused: false, now: NOW, message: null, ...over });
  const item = (over: Partial<WaitingItem>): WaitingItem => ({ ...review({ ask: null }), fromDevice: "THEM", msgId: "1", threadId: "T1", target: "ME/web", toHandle: null, at: NOW, decidedAt: null, decidedBy: null, tag: "TH", name: "Nabila", ...over });

  test("plain chat says nothing", () => {
    silent(body([msg(), byHand()]));
    silent(body([msg({ review: plain, desk: "manager" }), ours({ auto: true, desk: "manager" })]));
    silent(says({ desk: "quiet" }));
    silent(says({ review: review({ state: "limited", ask: null }) }));
  });
  test("on its way, being read, busy, slowed", () => {
    expect(says({})).toContain("Baru reads this when it is done.");
    for (const desk of ["running", "manager-running"] as const) expect(says({ desk })).toContain("Baru is reading…");
    expect(says({ desk: "running", why: "busy" })).toContain("Baru is working. It reads this when it is done.");
    for (const why of ["hour", "loop"]) expect(says({ why, goesAt: LATER })).toContain("Baru takes the next messages at 14:05.");
    expect(says({ why: "hour", goesAt: NOW - 1 })).toContain("Baru reads this when it is done."); // the time has come
    for (const out of [says({}), says({ why: "busy" }), says({ why: "hour", goesAt: LATER })]) expect(out).not.toContain("<button");
  });
  test("a message without a request that waits gets the line, never a card", () => {
    const waiting = review({ ask: null });
    const held = (over: Partial<WaitingItem>) => says({ review: waiting }, meta({ waiting: [item(over)] }));
    expect(held({ held: "unable" })).toContain("Baru can&#x27;t read messages now. It tries again by itself.");
    expect(held({ held: "limit", heldUntil: LATER })).toContain("Baru takes the next messages at 14:05.");
    expect(held({ held: null })).toContain("Baru reads this when it is done.");
    expect(held({ held: "unable" })).not.toContain(CARD);
  });
  test("a loop stops with Let them go on; the day's pace offers Let it in now", () => {
    const loop = says({ why: "loop" });
    expect(loop).toContain("Baru and Rusa wrote 40 messages without you.");
    expect(loop).toContain(">Let them go on</button>");
    expect(body([msg({ review: plain, why: "loop" }), ours()])).toContain(">Let them go on<"); // our manager wrote last
    expect(body([msg({ review: plain, why: "loop" }), byHand()])).not.toContain("Let them go on");
    const day = says({ why: "day", goesAt: LATER });
    expect(day).toContain("Nabila&#x27;s device wrote a lot today. The rest goes in at 14:05.");
    expect(day).toContain(">Let it in now</button>");
    expect(LOOP_STOP).toBe(AUTO_TURN_LIMIT);
    // Stopped with no message that says why: nothing to pass on, so no button that can only fail.
    const old = body([msg({ review: plain })], { data: data([msg({ review: plain })], true) });
    expect(old).toContain("Baru and Rusa wrote 40 messages without you. Write something and they go on.");
    expect(old).not.toContain("Let them go on");
  });
  test("a terminal, a budget, a failure and no answer say the reason", () => {
    const auto = body([msg({ review: plain, desk: "replied", why: "terminal" }), ours({ auto: true, desk: null })]);
    expect(auto).toContain("Baru runs in a terminal, so an automatic reply went out.");
    expect(says({ why: "budget" })).toContain("Baru is paused by its budget.");
    expect(says({ desk: "failed" })).toContain("Baru couldn&#x27;t reply. Write back yourself.");
    expect(says({ desk: "failed", reads: true })).toContain("Baru couldn&#x27;t read it.");
    expect(says({ desk: "off" })).toContain("No answer went out. Write back yourself.");
    silent(body([msg({ review: plain, desk: "failed" }), byHand()]));
  });
  test("Central reads and does not answer (#326)", () => {
    expect(says({ desk: "manager", reads: true })).toContain("Read by Baru.");
    expect(says({ desk: "manager" })).not.toContain("Read by");
    expect(body([msg({ desk: "manager", reads: true, review: review() })])).not.toContain("Read by"); // a request: the card says it
  });
  test("a switch that is off says so with Turn on, also with nothing waiting", () => {
    for (const m of [meta({ contact: { direct: false } }), meta({ contact: { perms: { directory: true, call: false, projects: null } } }), meta({ settings: { talk: false } }), meta({ settings: { managersOff: ["ME/web"] } }), meta({ settings: { devicesOff: ["THEM"] } })]) {
      const out = body([msg(), byHand()], { meta: m });
      expect(out).toContain("Messages from Nabila are off.");
      expect(out).toContain(">Turn on</button>");
    }
    silent(body([msg(), byHand()], { meta: meta({ contact: { direct: undefined } }) })); // an older server names no switch
  });
  test("Turn on changes only what is off; the general switches don't touch the owner's own computer", () => {
    expect(switchesOff(contact(), settings, ["ME/web"])).toBeNull();
    expect(switchesOff(contact({ direct: false, perms: { directory: true, call: false, projects: null } }), { ...settings, talk: false, managersOff: ["ME/web", "ME/x"], devicesOff: ["THEM"] }, ["ME/web"]))
      .toEqual({ perms: { call: true, direct: true }, settings: [{ talk: true }, { device: "THEM", talk: true }, { manager: "ME/web", talk: true }] });
    expect(switchesOff(contact({ trust: "mine", direct: false }), { ...settings, talk: false }, ["ME/web"])).toBeNull();
    expect(switchesOff(contact({ blocked: true, direct: false }), settings)).toBeNull();
  });
  test("the manager on the other side, and one of two managers here, can be turned on too", () => {
    expect(threadOff(data([msg()]), meta({ settings: { managersOff: ["THEM/rusa"] } }), null)).toEqual({ perms: {}, settings: [{ manager: "THEM/rusa", talk: true }] });
    const local: ThreadData = { ...data([]), thread: { ...data([]).thread, members: [{ handle: "ME/web", label: "baru" }, { handle: "ME/api", label: "kambing" }] } };
    expect(threadOff(local, meta({ settings: { managersOff: ["ME/api", "ME/x"] } }), null)).toEqual({ perms: {}, settings: [{ manager: "ME/api", talk: true }] });
    expect(threadOff(local, meta(), null)).toBeNull();
  });
  test("the owner's own computer: only a message that waits for it names the switch", () => {
    const m = meta({ contact: { trust: "mine", direct: false } });
    expect(threadOff(data([msg()]), m, msg())).toBeNull();
    expect(threadOff(data([msg()]), m, msg({ why: "off" }))).toEqual({ perms: { direct: true }, settings: [] });
  });
  test("a project they may not see is no switch: the line says where to look, without a button that changes nothing", () => {
    const out = body([msg({ review: plain, desk: "off", why: "off" })]);
    expect(out).toContain("Messages from Nabila don&#x27;t reach Baru. Check what Nabila can see in Inbox › People.");
    expect(out).not.toContain("Turn on");
  });
  test("Stop all comes first and offers Resume; what the button led to is said beside it", () => {
    const out = says({ why: "busy" }, meta({ settings: { stopAll: true }, contact: { direct: false } }));
    expect(out).toContain("All messages are stopped.");
    expect(out).toContain(">Resume</button>");
    expect(out).not.toContain("Turn on");
    expect(body([msg()], { meta: meta({ settings: { stopAll: true } }), notes: { [LINE]: "Couldn't resume" } })).toContain("Couldn&#x27;t resume");
  });
  test("on a paired phone the line says where its button works instead of offering it", () => {
    const out = body([msg()], { meta: meta({ settings: { stopAll: true } }), phone: true });
    expect(out).toContain("All messages are stopped.");
    expect(out).toContain(PHONE_LINE_HINT);
    expect(out).not.toContain(">Resume</button>");
  });
  test("a word this version doesn't know shows the plain line", () => {
    expect(stateLine(facts({ message: { review: plain, desk: null, why: "moon" } }))).toEqual(stateLine(facts({ message: { review: plain, desk: null } })));
  });
  test("a request that waits needs no line under it", () => expect(stateLine(facts({ message: { review: review(), desk: "manager" } }))).toBeNull());
});

describe("conversation", () => {
  test("header: who and where, presence and the menu; no badge and no switch", () => {
    const out = header();
    expect(out).toContain("Rusa · Nabila&#x27;s computer");
    expect(out).toContain("Seen 5m ago");
    for (const text of ['aria-label="Back to the list"', "Mute Rusa", "New topic", "Block"]) expect(out).toContain(text);
    for (const s of OLD_WORDS) expect(out).not.toContain(s);
    expect(out).toMatch(/<button[^>]*class="[^"]*md:hidden[^"]*"[^>]*aria-label="Back to the list"/); // the list is beside it on a wide screen
    expect(disabled(header({ phone: true }), "Block")).toBe(false); // a paired phone may block
  });
  test("automatic reply tag, delivery ticks with labels, and the request under its message", () => {
    const out = body([
      msg({ review: review() }),
      ours({ auto: true, text: "I've passed it on.", delivery: { state: "delivered" } }),
      byHand({ id: "3", delivery: { state: "failed", reason: "too big" } }),
    ]);
    expect(out).toContain("Automatic reply");
    expect(out).toContain('aria-label="delivered"');
    expect(out).toContain("Not delivered: too big");
    expect(out).toContain(">Do it<");
    expect(body([ours({ auto: true, desk: "manager" })])).not.toContain("Automatic reply"); // the manager's own answer
  });
  test("a request without a thread here can still be decided, and its device blocked", () => {
    const item = { id: "THEM:9", fromDevice: "THEM", threadId: "GONE", target: "ME/web", name: "Nabila", text: "please look", ask: "look at it", state: "waiting", at: NOW, expiresAt: NOW + 1000, file: null } as unknown as ReviewItem;
    const orphan = orphanThread("GONE", [item])!;
    const m = { ...meta(), thread: null };
    expect(threadParts(orphan, m)).toMatchObject({ manager: { name: "Baru" }, friend: true, contact: { deviceId: "THEM" } });
    expect(body([], { data: orphan, meta: m })).toContain(">Do it<");
    const top = header({ data: orphan, meta: m });
    expect(top).toContain(">Block</button>");
    expect(top).not.toContain("New topic");
    expect(orphanThread("OTHER", [item])).toBeNull();
  });
  test("managers are found by handle", () => expect(findManager(meta().overview, "ME/none")).toBeNull());
  test("the composer is labelled, and loading is announced", () => {
    const out = html(createElement(ThreadComposer, { id: "T1", to: "Rusa", topic: false, onCancelTopic: () => {}, send: async () => {} }));
    expect(out).toContain('aria-label="Write to Rusa"');
    expect(out).toContain('aria-label="Send"');
    expect(out).toContain("Attach a file");
    expect(html(createElement(InboxThread, { id: "t:T1", onChanged: () => {} }))).toContain("Loading…");
  });
});

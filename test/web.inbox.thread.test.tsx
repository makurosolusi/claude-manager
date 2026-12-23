import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InboxRequest, type InboxRequestProps } from "../src/web/components/inbox.request.tsx";
import { ThreadComposer } from "../src/web/components/inbox.composer.tsx";
import {
  InboxThread, orphanThread, ThreadBody, ThreadHeader, threadParts,
  type ThreadBodyProps, type ThreadData, type ThreadMessageView, type ThreadMeta,
} from "../src/web/components/inbox.thread.tsx";
import { fileLine } from "../src/web/components/peers.chat.file.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { decide, findManager, oneAtATime, outcomeText, revealHidden, type Act, type WaitingItem } from "../src/web/lib/inbox.thread.view.ts";
import type { MessageReview, ReviewItem } from "../src/web/lib/messages.client.ts";

// test-only fixtures: invented people and devices
const NOW = Date.parse("2026-12-22T12:00:00Z");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const review = (over: Partial<MessageReview> = {}): MessageReview => ({ id: "THEM:1", state: "waiting", ask: "fix the login page", expiresAt: NOW + 1e6, ...over });
const msg = (over: Partial<ThreadMessageView> = {}): ThreadMessageView => ({
  id: "1", at: NOW - 60_000, mine: false, text: "Can you fix the login page?", read: true, label: "rusa", who: { name: "Rusa", animal: "rusa", device: "Nabila", project: null }, review: null, ...over,
});
const data = (messages: ThreadMessageView[], paused = false): ThreadData => ({
  thread: { id: "T1", title: "", paused, members: [{ handle: "ME/web", label: "baru" }, { handle: "THEM/rusa", label: "rusa" }] }, messages,
});
const meta = (over: { status?: string; calls?: boolean; desk?: "running" | null } = {}): ThreadMeta => ({
  overview: {
    me: { deviceId: "ME", tag: "ME", name: "mine", hidden: [], projects: [{ project: "web", managers: [{ handle: "ME/web", address: "a", label: "web", name: null, call: "baru", status: over.status ?? "waiting", task: null }] }] },
    contacts: [{ deviceId: "THEM", tag: "TH", name: "Nabila", trust: "contact", blocked: false, lastSeen: NOW - 300_000, online: false, projects: [], state: "active", perms: { directory: true, call: over.calls ?? true, projects: null }, via: null }],
    invites: [], linking: [],
  },
  thread: { id: "T1", title: "", members: 2, paused: false, unread: 0, kind: "friend", people: [{ name: "Rusa", animal: "rusa", device: "Nabila", project: null }], desk: over.desk ?? null },
});
const body = (messages: ThreadMessageView[], over: Partial<ThreadBodyProps> = {}) => html(createElement(ThreadBody, {
  data: data(messages), meta: meta(), now: NOW, phone: false, busy: null, notes: {}, redirected: {}, older: false, onOlder: () => {}, onDecide: () => {}, ...over,
}));
const card = (over: Partial<InboxRequestProps> = {}) => html(createElement(InboxRequest, {
  review: review(), from: "Rusa", text: "Can you fix the login page?", manager: { handle: "ME/web", name: "Baru", status: "waiting" },
  choices: [{ handle: "ME/api", label: "kambing@api" }], phone: false, busy: false, onDecide: () => {}, ...over,
}));
const disabled = (out: string, label: string) => new RegExp(`<button[^>]*\\sdisabled=""[^>]*>${label}</button>`).test(out);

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
  test("the card, the bubble and file names show them", () => {
    const out = body([msg({ text: "delete ‮txt.all", review: review() })]);
    expect(out).toContain("delete ⟨U+202E⟩txt.all");
    expect(out).toContain("Hidden characters found");
    expect(body([msg({ text: "a​b" })])).toContain("a⟨U+200B⟩b");
    expect(fileLine({ name: "gpj‮.md", type: "text/markdown", size: 10 })).toStartWith("gpj⟨U+202E⟩.md");
  });
});

describe("request card", () => {
  test("says who asks for what, the friend's words in full, and the four buttons", () => {
    const out = body([msg({ text: "word ".repeat(600) + "THE-END", review: review() })]);
    expect(out).toContain("Rusa asks for work");
    expect(out).toContain("fix the login page");
    expect(out.split("THE-END")).toHaveLength(3); // in the bubble, and raw in the card: a Yes covers these words, not the ask
    expect(body([msg({ text: "**run** `x`", review: review() })])).toContain(">**run** `x`</blockquote>");
    for (const label of ["Yes, let Baru do it", ">No<", "Another manager…", ">Block<"]) expect(out).toContain(label);
  });
  test("friend text is never a link, image or HTML", () => {
    const out = body([msg({ text: '[x](https://evil.example) <img src="https://evil.example/a.png">', review: review() })]);
    expect(out).not.toMatch(/<(a|img)[\s>]/);
  });
  test("a phone sees why the decisions are off", () => {
    const out = card({ phone: true });
    for (const label of ["Yes, let Baru do it", "No", "Another manager…", "Block"]) expect(disabled(out, label)).toBe(true);
    expect(out).toContain("This phone can only look.");
  });
  test("buttons are off while a decision runs; without the words there is no Yes", () => {
    expect(disabled(card({ busy: true }), "No")).toBe(true);
    const out = card({ text: null });
    expect(disabled(out, "Yes, let Baru do it")).toBe(true);
    expect(out).toContain("not stored on this device");
  });
  test("with no manager here there is no Yes, only another manager", () => {
    const out = card({ manager: null });
    expect(out).not.toContain("Yes, let");
    expect(out).toContain("Another manager…");
  });
  test("after deciding: yes, no, expired and held back, with a note when there is one", () => {
    expect(card({ review: review({ state: "forwarded" }) })).toContain("You said Yes. Baru has it.");
    expect(card({ review: review({ state: "redirected" }), givenTo: { handle: "ME/api", name: "Kambing", status: "working" }, working: true })).toContain("Kambing is working on it");
    expect(card({ review: review({ state: "rejected" }) })).toContain("You said No.");
    expect(card({ review: review({ state: "expired" }), note: "This request already expired. Nothing ran." })).toContain("already expired");
    expect(outcomeText(review({ state: "limited" }), "Baru")).toContain("Held back");
    expect(card({ review: review({ state: "rejected" }) })).not.toContain("<button");
  });
  test("a message already dealt with keeps everything in the menu", () => {
    const out = card({ review: review({ state: "direct", ask: null }) });
    expect(out).toContain('aria-label="Message options"');
    for (const label of ["Send to Baru", "Yes, let Baru do it", ">No<", ">Block<"]) expect(out).toContain(label);
    expect(out).not.toContain("<section");
  });
});

describe("deciding", () => {
  const refuse = (message: string): Act => async () => { throw new ApiWriteError("POST", "/api/peers/forward", 409, message, "conflict"); };
  test("Yes and No are one call each: the server tells the friend about a No, so the page doesn't say it again", async () => {
    const calls: string[] = [];
    const act: Act = async (a, id, to) => { calls.push(`${a} ${id} ${to ?? ""}`.trim()); return { delivered: true }; };
    expect(await decide(act, { action: "forward", id: "THEM:1", manager: "Baru" })).toBeNull();
    expect(await decide(act, { action: "reject", id: "THEM:1", manager: "Baru" })).toBeNull();
    expect(calls).toEqual(["forward THEM:1", "reject THEM:1"]);
    const thread = await Bun.file(new URL("../src/web/components/inbox.thread.tsx", import.meta.url)).text();
    expect(thread).not.toContain("said no");
  });
  test("decided, expired, not running and failures are said in plain words", async () => {
    const d = { action: "forward" as const, id: "THEM:1", manager: "Baru" };
    expect(await decide(refuse("ABCD/1 was already forwarded"), d)).toBe("This was already decided.");
    expect(await decide(refuse("ABCD/1 was decided meanwhile"), d)).toBe("This was already decided.");
    expect(await decide(refuse("ABCD/1 was already expired"), d)).toContain("already expired");
    expect(await decide(async () => ({ delivered: false }), d)).toContain("Baru isn't running here");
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

describe("conversation", () => {
  test("header: who and where, presence, the badge with its tooltip, and the menu", () => {
    const out = html(createElement(ThreadHeader, { data: data([msg()]), meta: meta(), now: NOW, phone: false, busy: false, onBack: () => {}, onMute: () => {}, onNewTopic: () => {}, onReplies: () => {}, onDirect: () => {}, onBlock: () => {} }));
    expect(out).toContain("Rusa · Nabila&#x27;s computer");
    expect(out).toContain("Seen 5m ago");
    expect(out).toContain("Message only");
    expect(out).toContain("Nothing runs on your computer unless you say Yes.");
    for (const text of ['aria-label="Back to the list"', "Mute Rusa", "New topic", "Turn automatic replies off", "Block"]) expect(out).toContain(text);
    expect(out).toMatch(/<button[^>]*class="[^"]*md:hidden[^"]*"[^>]*aria-label="Back to the list"/); // the list is beside it on a wide screen
  });
  test("automatic reply tag, delivery ticks with labels, and the request under its message", () => {
    const out = body([
      msg({ review: review() }),
      msg({ id: "2", mine: true, auto: true, text: "I've passed it on.", delivery: { state: "delivered" } }),
      msg({ id: "3", mine: true, text: "hi", who: { name: "You", animal: null, device: "mine", project: null }, delivery: { state: "failed", reason: "too big" } }),
    ]);
    expect(out).toContain("Automatic reply");
    expect(out).toContain('aria-label="delivered"');
    expect(out).toContain("Not delivered: too big");
    expect(out).toContain("Yes, let Baru do it");
  });
  test("replying, paused and failed lines use the agreed words", () => {
    expect(body([msg({ desk: "running" })])).toContain("Baru is replying…");
    expect(body([msg()], { data: data([msg()], true) })).toContain("Automatic replies paused after 20 messages. Write something to continue.");
    const failed = body([msg({ desk: "failed", review: review({ state: "direct" }) })]);
    expect(failed).toContain("Baru couldn&#x27;t reply. Write back yourself, or send it to Baru.");
    expect(failed).toContain("Send to Baru");
    expect(body([msg({ desk: "failed" }), msg({ id: "2", mine: true })])).not.toContain("couldn&#x27;t reply");
    expect(body([msg({ desk: "failed", review: review({ state: "forwarded" }) })])).not.toContain("couldn&#x27;t reply");
  });
  test("with automatic replies off, an open message says so and can be sent to the manager in one tap", () => {
    const out = body([msg({ desk: "off", review: review({ state: "direct" }) })]);
    expect(out).toContain("Automatic replies are off here. Write back yourself, or send it to Baru.");
    expect(out).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>Send to Baru<\/button>/);
    expect(body([msg({ desk: "off", review: review({ state: "rejected" }) })])).not.toContain("Automatic replies are off");
  });
  test("working after Yes comes from the manager's status, the desk's reply notwithstanding", () => {
    const messages = [msg({ review: review({ state: "forwarded" }) }), msg({ id: "2", mine: true, auto: true })];
    expect(body(messages, { meta: meta({ status: "working" }) })).toContain("Baru is working on it");
    expect(body(messages)).not.toContain("is working on it");
  });
  test("waiting messages without a thread can still be decided", () => {
    const item = { id: "THEM:9", threadId: "GONE", target: "ME/web", name: "Nabila", text: "please look", state: "waiting", at: NOW, expiresAt: NOW + 1000, file: null } as unknown as ReviewItem;
    const orphan = orphanThread("GONE", [item])!;
    expect(threadParts(orphan, { ...meta(), thread: null }).manager?.name).toBe("Baru");
    expect(body([], { data: orphan, meta: { ...meta(), thread: null } })).toContain("Yes, let Baru do it");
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

describe("straight to the manager", () => {
  const header = (m: ThreadMeta, phone = false) => html(createElement(ThreadHeader, { data: data([msg()]), meta: m, now: NOW, phone, busy: false, onMute: () => {}, onNewTopic: () => {}, onReplies: () => {}, onDirect: () => {}, onBlock: () => {} }));
  const withDirect = (direct?: boolean): ThreadMeta => {
    const m = meta();
    m.overview.contacts[0]!.direct = direct;
    return m;
  };
  const greeting = (over: Partial<ThreadMessageView> = {}) => msg({ text: "Hello there", desk: "off", review: review({ state: "direct", ask: null }), ...over });

  test("a greeting that waits shows Send to and No first, the rest in the menu, and says who it was written to", () => {
    const out = body([greeting()]);
    expect(out).toContain("Rusa wrote to Baru");
    expect(out).not.toContain("asks for work");
    expect(out).toContain("It can answer, but it starts no work.");
    const before = out.slice(0, out.indexOf('aria-label="Message options"'));
    expect(before).toContain(">Send to Baru</button>");
    expect(before).toContain(">No</button>");
    expect(before).toMatch(/<button[^>]*class="[^"]*\bsm:min-h-8\b[^"]*"[^>]*>Send to Baru</); // as high as No beside it
    for (const label of ["Yes, let Baru do it", "Another manager…", ">Block<"]) {
      expect(before).not.toContain(label);
      expect(out).toContain(label);
    }
  });
  test("a work request puts Send to first, then Yes, No, Another manager and Block", () => {
    const out = card();
    const at = [">Send to Baru<", "Yes, let Baru do it", ">No<", "Another manager…", ">Block<"].map((l) => out.indexOf(l));
    expect(at.every((n, i) => n > (at[i - 1] ?? -1))).toBe(true);
    expect(out).not.toContain('aria-label="Message options"');
  });
  test("decisions are off on a phone, Send to too", () => expect(disabled(card({ phone: true }), "Send to Baru")).toBe(true));
  test("after Send to, or while the manager has it, it cannot be sent twice", () => {
    const sent = card({ sent: true });
    expect(sent).toContain("Sent to Baru as a message.");
    expect(sent).not.toContain(">Send to Baru<");
    expect(card({ handled: true })).not.toContain(">Send to Baru<");
    expect(body([greeting({ desk: "manager-running" })])).not.toContain(">Send to Baru<");
  });
  test("decide: Send to is one message call, and says when the manager is not running", async () => {
    const calls: string[] = [];
    const d = { action: "message" as const, id: "THEM:1", manager: "Baru" };
    expect(await decide(async (a) => { calls.push(a); return { delivered: true }; }, d)).toBeNull();
    expect(calls).toEqual(["message"]);
    expect(await decide(async () => ({ delivered: false }), d)).toContain("Baru isn't running here");
  });
  test("the header switch shows the contact's state, and hides for an older server", () => {
    const on = header(withDirect(true));
    expect(on).toContain('role="switch" aria-checked="true"');
    expect(on).toContain("Goes straight to Baru");
    expect(on).toContain("starts no work. Off: their messages wait for you.");
    expect(header(withDirect(false))).toContain('aria-checked="false"');
    expect(header(withDirect(undefined))).not.toContain('role="switch"');
    expect(header(withDirect(true), true)).toMatch(/role="switch"[^>]*disabled=""/);
  });
  describe("the switch is on and a message waits all the same", () => {
    const until = new Date(2026, 11, 23, 14, 5).getTime();
    const held = (over: Partial<WaitingItem>): WaitingItem => ({ ...review({ ask: null }), fromDevice: "THEM", msgId: "1", threadId: "T1", target: "ME/web", toHandle: null, at: NOW, decidedAt: null, decidedBy: null, tag: "TH", name: "Nabila", ...over });
    const withHeld = (...waits: WaitingItem[]): ThreadData => ({ ...data([greeting({ desk: null, review: review({ ask: null }) })]), waits });
    const head = (d: ThreadData, direct = true) => html(createElement(ThreadHeader, { data: d, meta: withDirect(direct), now: NOW, phone: false, busy: false, onMute: () => {}, onNewTopic: () => {}, onReplies: () => {}, onDirect: () => {}, onBlock: () => {} }));

    test("the line by the switch names the reason; off, or with only a request, it says nothing", () => {
      expect(head(withHeld(held({ held: "unable" })))).toContain("Baru can&#x27;t take messages now, so this waits for you.");
      expect(head(withHeld(held({ held: "limit", heldUntil: until })))).toContain("Hourly limit reached. The rest goes to Baru at 14:05.");
      expect(head(withHeld(held({ held: null })))).toContain("A message here waits for you.");
      expect(head(withHeld(held({ held: "limit", heldUntil: until }), held({ held: "unable" })))).toContain("can&#x27;t take messages now"); // what needs him comes first
      for (const out of [head(withHeld(held({ held: "unable" })), false), head(withHeld(held({ held: null, ask: "fix it" }))), head(withHeld())]) expect(out).not.toContain("waits for you.<");
    });

    test("one held by the hourly limit gets no card: it says when it goes in, the rest is in the menu", () => {
      const out = body([], { data: withHeld(held({ held: "limit", heldUntil: until })) });
      expect(out).toContain("Goes to Baru at 14:05.");
      expect(out).not.toContain("wrote to Baru");
      expect(out).toContain(">Send to Baru</button>");
      expect(body([], { data: withHeld(held({ held: "unable" })) })).toContain("Rusa wrote to Baru");
    });

    test("the plain card repeats the bubble above it only when hidden characters were found", () => {
      expect(body([greeting()]).split("Hello there")).toHaveLength(2);
      const out = body([greeting({ text: "Hello​ there" })]);
      expect(out.split("Hello⟨U+200B⟩ there")).toHaveLength(3);
      expect(out).toContain("Hidden characters found");
    });
  });
  test("a manager that only reads: Read by, never a promise of an answer (#326)", () => {
    const read = body([greeting({ desk: "manager", reads: true })]);
    expect(read).toContain("Read by Baru.");
    expect(read).not.toContain("wrote to Baru");
    expect(body([greeting({ desk: "manager" })])).not.toContain("Read by");
    expect(body([greeting({ desk: "manager", reads: true }), msg({ id: "2", mine: true })])).not.toContain("Read by");
    expect(body([greeting({ desk: "manager", reads: true, review: review() })])).not.toContain("Read by"); // a request: the card says it
    expect(body([greeting({ desk: "failed", reads: true })])).toContain("Baru couldn&#x27;t read it. Write back yourself, or send it to Baru.");
    const waits = body([greeting({ reads: true })]);
    expect(waits).toContain("It only reads it: no answer, no work.");
    expect(waits).not.toContain("It can answer");
  });
  test("the manager reading is said in words, and its own answer has no automatic tag", () => {
    expect(body([greeting({ desk: "manager-running" })])).toContain("Baru is reading it…");
    expect(body([msg({ id: "2", mine: true, auto: true, desk: "manager", text: "Hi" })])).not.toContain("Automatic reply");
  });
});

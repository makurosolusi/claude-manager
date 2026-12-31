import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { cardTitle, closesItself, MessagePopup, MessagePopupView, type MessagePopupViewProps } from "../src/web/components/message.popup.tsx";
import { CARDS_MAX, FoldedCount, NotifyOffer, offerFor, onScreen } from "../src/web/components/peer.notice.tsx";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import { RequestAnswer } from "../src/web/components/inbox.request.tsx";
import { PeopleCardView, type PeopleCard } from "../src/web/components/people.notice.tsx";
import { Toast, TOASTER_REGION } from "../src/web/components/toaster.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { MessageNotifyView, systemState } from "../src/web/components/settings.notify.messages.tsx";
import { detailsOf, frameDetails, waitsForDecision } from "../src/web/lib/peer.details.ts";
import { addCard, addKeys, CLOSED_KEY, dropClosed, readKeys, showsThread, type PeerMessage, type PopupCard } from "../src/web/lib/peer.notice.ts";
import { DEFAULT_PREFS, INSECURE_LINE, notifySystem, OFFER_LINE, parsePrefs, permissionOf, type SystemDeps } from "../src/web/lib/peer.system.ts";
import { secureHint } from "../src/web/lib/secure.context.ts";
import { tabStatus, titleFor } from "../src/web/lib/tab.status.ts";

const MSG: PeerMessage = { type: "peerMessage", id: "DEV:m1", threadId: "t 1", from: "Rina, manager fox", preview: "hello", at: 1, sound: true, port: 5757, kind: "request" };
const card = (m: Partial<PeerMessage> = {}): PopupCard => addCard([], { ...MSG, ...m })[0]!;
const overview = { me: { deviceId: "me", tag: "ME", name: "mine", hidden: [], projects: [{ project: "p", managers: [{ handle: "me/parrot", address: "", label: "parrot", name: null, call: "parrot", animal: "parrot", status: "idle", task: null }] }] }, contacts: [], invites: [], linking: [] };
const thread = { id: "t 1", title: "", members: 2, paused: false, unread: 1, people: [{ name: "Peacock", animal: "peacock", device: "office", project: null }], last: null };
const review = { id: "r1", fromDevice: "DEV", msgId: "m1", threadId: "t 1", target: "me/parrot", toHandle: null, state: "waiting" as const, at: 1, expiresAt: 2, decidedAt: null, decidedBy: null, tag: "AB", name: "office", ask: "run the checks" as string | null, text: "full words‮ here" };
const details = detailsOf(MSG, { threads: [thread], reviews: [review], overview });

const noop = () => undefined;
/** [label, variant, size] of the text buttons. */
const buttons = (html: string) => [...html.matchAll(/data-variant="(\w+)" data-size="([\w-]+)"[^>]*>([^<]+)</g)].map((m) => [m[3], m[1], m[2]]);
const view = (p: Partial<MessagePopupViewProps> = {}) => renderToStaticMarkup(
  <MessagePopupView card={card()} details={details} showText busy={false} done={null} error={null} replying={false} draft="" left={null}
    onDraft={noop} onReply={noop} onSend={noop} onDecide={noop} onOpen={noop} onClose={noop} {...p} />);

describe("the card", () => {
  test("face, name, device, title, the stored text with hidden characters written out", () => {
    expect(details).toMatchObject({ name: "Peacock", device: "office", animal: "peacock", hasThread: true, manager: { name: "Parrot" }, review: { id: "r1", state: "waiting" } });
    const html = view();
    // The title is the way into the conversation, in every card.
    expect(html).toMatch(/<h2><button type="button" class="focus-ring [^"]*hover:underline[^"]*">Peacock asks: run the checks<\/button><\/h2>/);
    for (const s of ['class="min-w-0 truncate">office</span></span> · ','data-animal="peacock"', "⟨U+202E⟩", "Hidden characters found"]) expect(html).toContain(s);
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("lucide-message-square"); // the face fills the slot
    // A system notification and a card with hidden text don't say what is asked.
    expect(cardTitle(details)).toBe("Peacock asks for work");
    expect(cardTitle({ ...details, review: { ...details.review!, ask: null } }, true)).toBe("Peacock wrote to Parrot");
    expect(view({ details: { ...details, text: "<img src=x>" } })).toContain("&lt;img src=x&gt;");
  });

  test("before the conversation is read the frame speaks; hidden text is left out", () => {
    expect(view({ details: frameDetails(MSG) })).toContain("Rina, manager fox wrote to you");
    expect(view({ details: frameDetails(MSG) })).toMatch(/<h2><button [^>]*>Rina, manager fox wrote to you</);
    const hidden = view({ showText: false });
    expect(hidden).toContain("Message text is hidden.");
    expect(hidden).not.toContain("full words");
    expect(hidden).not.toContain("run the checks");
  });

  test("a message that only waits asks for nothing: Reply and Open, no yes or no, no alarm", () => {
    const html = view({ details: { ...details, review: { ...details.review!, ask: null } } });
    expect(html).toContain('role="status"');
    expect(buttons(html)).toEqual([["Reply", "outline", "xs"], ["Open", "outline", "xs"]]);
    for (const s of [">Do it<", ">Decline<","Send to", "Read it all", "lucide-triangle-alert"]) expect(html).not.toContain(s);
    expect(view({ card: card({ kind: "unanswered" }), details: { ...details, review: null } })).toContain('role="alertdialog"'); // a failed reply
  });

  test("a short request is an alertdialog with Do it and Decline, nothing else, and no countdown; a handled one is a status", () => {
    const needs = view({ replying: true });
    expect(needs).toContain('role="alertdialog"');
    for (const s of ["lucide-triangle-alert", "border-tone-warning", "border-2", "<input", "this tab"]) expect(needs).not.toContain(s);
    // Small buttons as in a toast; only the yes is filled.
    expect(buttons(needs)).toEqual([["Do it", "default", "xs"], ["Decline", "outline", "xs"]]);
    for (const s of ["Send to", "Yes, let", "Another manager", ">Block<"]) expect(needs).not.toContain(s);
    const calm = view({ card: card({ kind: "handled" }), details: { ...details, review: null }, left: 7 });
    expect(calm).toContain('role="status"');
    expect(calm).not.toContain("alertdialog");
    expect(calm).not.toContain(">Do it<");
    expect(calm).toContain("Closes in 7 s");
    expect(calm).toContain("motion-reduce:transition-none");
    expect(waitsForDecision(MSG, { ...details.review!, state: "forwarded" })).toBe(false);
  });

  test("one Central only read stays, says so by its call name, and only a handled one counts down", () => {
    const read = card({ kind: "read" }), answered = { ...details, review: { ...details.review!, state: "direct" as const } };
    const html = view({ card: read, details: answered });
    expect(html).toContain("Parrot read it. It does not answer.");
    expect(html).toContain('role="status"'); // nothing is asked
    expect(html).not.toContain("lucide-triangle-alert");
    for (const s of [">Reply<", ">Open<"]) expect(html).toContain(s);
    expect(view({ card: read, details: frameDetails(read.latest) })).toContain("Central read it. It does not answer.");
    expect(view({ card: read, details: answered, done: "Sent." })).not.toContain("does not answer");
    expect(view()).not.toContain("does not answer");
    // An older request on the same card: the line would be read as being about that one.
    expect(view({ card: read, details })).not.toContain("does not answer");
    const kinds = ["request", "answer", "unanswered", "read", "handled"] as const;
    expect(kinds.filter((kind) => closesItself(card({ kind }).latest, null))).toEqual(["handled"]);
    expect(closesItself(card({ kind: "handled" }).latest, details.review)).toBe(false);
  });

  test("reply open, then what happened or why not; a count for several messages", () => {
    const open = view({ details: { ...details, review: { ...details.review!, ask: null } }, replying: true, draft: "on my way" });
    expect(open).toContain('aria-label="Reply to Peacock"');
    expect(open).toContain('value="on my way"');
    const done = view({ done: "Sent." });
    expect(done).toContain("Sent.");
    expect(done).not.toContain(">Do it<");
    expect(view({ error: "Couldn't send" })).toContain('role="alert"');
    expect(view({ card: addCard(addCard([], MSG), { ...MSG, id: "DEV:m2" })[0]!, details: frameDetails(MSG) })).toContain("2 new messages");
    expect(view({ details: { ...details, hasThread: false } })).not.toContain(">Reply<");
  });

  test("every card: slot, one text column, then the cross; a sender without a face gets the message icon", () => {
    const plain = view({ details: frameDetails(MSG), replying: true, error: "Couldn't send", left: 5 });
    expect(plain).toMatch(/<section[^>]*items-start gap-3[^>]*><span class="flex size-6 shrink-0 items-center justify-center"><svg[^>]*lucide-message-square[^>]*text-tone-info-fg/);
    // Everything but the icon and the cross is inside the column.
    expect(plain).toMatch(/<\/svg><\/span><div class="min-w-0 flex-1 pt-0.5 [^"]*flex flex-col gap-2"><header>.*<\/div><button[^>]*aria-label="Dismiss notice"[^>]*>(?:(?!<\/button>).)*<\/button><\/section>$/);
  });

  test("targets are 44px on a phone, the box is top right or a top sheet and leaves the page clickable", () => {
    const html = view({ details: { ...details, file: { name: "plan.md", type: "text/markdown", size: 10, sha256: "x" } } });
    const all = html.match(/<button[^>]*>/g)!;
    expect(all).toHaveLength(5); // title, file, Open, Decline, X
    for (const b of all) expect(b).toContain("max-sm:min-h-11");
    expect(all.at(-1)).toContain("max-sm:min-w-11");
    for (const s of ["pointer-events-none", "sm:right-0", "sm:w-[25.5rem]", "max-h-[65dvh]"]) expect(TOASTER_REGION).toContain(s);
  });

  test("two cards and a toast share the box and the X", () => {
    const person: PeopleCard = { chat: { device: "d1", name: "Nabila", nickname: null, link: "linked", ready: "ready", caps: ["text"], online: false, lastSeen: null, muted: false, keep: 0, unread: 1, last: null }, seq: 1 };
    const all = [
      view(),
      renderToStaticMarkup(<PeopleCardView card={person} showText now={1} replying={false} draft="" busy={false} done={false} error={null} onReply={noop} onDraft={noop} onSend={noop} onOpen={noop} onClose={noop} onBlock={noop} />),
      renderToStaticMarkup(<Toast tone="info" onClose={noop}>Saved</Toast>),
    ];
    const x = (html: string) => /<button[^>]*aria-label="Dismiss notice"[^>]*>.*?<\/button>/.exec(html)![0];
    for (const html of all) {
      expect(html).toContain("rounded-xl border bg-card p-3 text-card-foreground shadow-lg");
      expect(x(html)).toBe(x(all[2]!));
    }
  });

  test("in the Inbox conversation a request's buttons keep their size", () => {
    const inbox = renderToStaticMarkup(<RequestAnswer from="Peacock" text="run the checks" able unread={false} opened={false} busy={false} onRead={noop} onDecide={noop} />);
    expect(buttons(inbox)).toEqual([["Do it", "default", "sm"], ["Decline", "outline", "sm"]]);
  });

  test("an Indonesian owner reads Indonesian; a plain message has Balas and Buka, no alarm", () => {
    setCurrentLang("id");
    try {
      const plain = view({ card: card({ kind: "handled" }), details: { ...details, review: null }, left: 7, replying: true });
      for (const s of ["Peacock menulis kepada Parrot</button></h2>",">Balas<", ">Buka<", 'aria-label="Tutup pemberitahuan"', 'aria-label="Balas Peacock"', 'placeholder="Tulis balasan"', 'aria-label="Kirim balasan"',
        "Tertutup dalam 7 detik"]) expect(plain).toContain(s);
      expect(plain).not.toContain("lucide-triangle-alert");
      for (const s of [">Reply<", ">Open<", "Closes in", "Turn on", "wrote to"]) expect(plain).not.toContain(s);
      expect(cardTitle(frameDetails(MSG))).toBe("Rina, manager fox menulis kepada Anda");
      expect(cardTitle(details)).toBe("Peacock meminta sesuatu dikerjakan");
      expect(view()).toContain("Peacock meminta: run the checks");
      expect(buttons(view()).map((b) => b[0])).toEqual(["Kerjakan", "Tolak"]);
      expect(buttons(view({ showText: false })).map((b) => b[0])).toEqual(["Buka", "Tolak"]);
      expect(view({ showText: false })).toContain("Isi pesan disembunyikan.");
      expect(view({ card: card({ kind: "read" }), details: frameDetails(MSG) })).toContain("Central sudah membacanya. Pesan ini tidak dijawab.");
      expect(view({ card: addCard(addCard([], MSG), { ...MSG, id: "DEV:m2" })[0]!, details: frameDetails(MSG) })).toContain("2 pesan baru");
      const two = addCard(addCard([], MSG), { ...MSG, id: "DEV:m2", kind: "answer" })[0]!;
      expect(view({ card: two })).toContain("+1 pesan lebih baru");
      expect(renderToStaticMarkup(<FoldedCount count={2} onExpand={noop} />)).toContain("2 lagi");
      expect(OFFER_LINE()).toBe("Tampilkan pesan juga saat tab ini di latar belakang?");
    } finally {
      setCurrentLang("en");
    }
    expect(OFFER_LINE()).toBe("Show messages also while this tab is in the background?");
  });
});

describe("Do it only with the whole message on screen", () => {
  const long = `Please run the checks.\n${"and report what you see. ".repeat(10)}\nThen DELETE the old folder.`;
  const of = (patch: Partial<typeof review> & { file?: { name: string; type: string; size: number; sha256: string } }) => detailsOf(MSG, { threads: [thread], reviews: [{ ...review, ...patch }], overview });
  /** Not all of it is on the card: Open and Decline, and no way to say yes from here. */
  const cut = (html: string) => {
    expect(buttons(html)).toEqual([["Open", "default", "xs"], ["Decline", "outline", "xs"]]);
    expect(html).not.toContain("Read it all");
  };

  test("a short stored text is unclamped and offers Do it at once", () => {
    const html = view({ details: of({ text: "run the checks" }) });
    expect(buttons(html)).toEqual([["Do it", "default", "xs"], ["Decline", "outline", "xs"]]);
    expect(html).not.toContain("line-clamp");
  });

  test("a long text is clamped: Open, never Do it", () => {
    const html = view({ details: of({ text: long }) });
    expect(html).toContain("line-clamp-3");
    cut(html);
  });

  test("more than three short lines, hidden text and an attachment each keep Do it off the card", () => {
    cut(view({ details: of({ text: "a\nb\nc\nd" }) }));
    const hidden = view({ showText: false, details: of({ text: "try it now" }) });
    cut(hidden);
    expect(hidden).not.toContain("try it now");
    const file = of({ text: "see file", file: { name: "plan.md", type: "text/markdown", size: 10, sha256: "x" } });
    cut(view({ details: file }));
    expect(view({ details: file, showText: false })).not.toContain("plan.md");
  });

  test("a file is one line with name and size that opens the conversation; a long or disguised name wraps", () => {
    const file = (name: string) => view({ details: of({ text: "see file", file: { name, type: "text/plain", size: 18 * 1024, sha256: "x" } }) });
    const html = file("catatan-build-semalam.txt");
    expect(html).toMatch(/<button type="button" class="focus-ring w-fit max-w-full [^"]*\[overflow-wrap:anywhere\][^"]*">catatan-build-semalam\.txt · 18 KB<\/button>/);
    for (const s of ["text/plain", "Attached", "manager"]) expect(html).not.toContain(`${s} ·`);
    expect(html).not.toContain("the manager");
    expect(file(`gpj‮${"a".repeat(200)}.txt`)).toContain(`gpj⟨U+202E⟩${"a".repeat(200)}.txt · 18 KB</button>`);
  });

  test("text not stored here, or no manager here to do it: Open and Decline", () => {
    const gone = of({ text: null as unknown as string });
    cut(view({ details: gone }));
    expect(view({ details: gone })).toContain("you can only decline");
    const nobody = view({ details: { ...of({ text: "run the checks" }), manager: null } });
    cut(nobody);
    expect(nobody).toContain("not here any more");
  });

  test("still loading: nothing to decide yet, and no Do it", () => {
    expect(buttons(view({ details: frameDetails(MSG) })).map((b) => b[0])).toEqual(["Reply", "Open"]);
  });
});

describe("an older request and a newer plain message", () => {
  const newer: PeerMessage = { ...MSG, id: "DEV:m2", preview: "also, hi", kind: "handled" };
  const both = addCard(addCard([], MSG), { ...newer, kind: "answer" })[0]!;
  const asks = { ...review, ask: "run the checks", text: "please run the checks" };

  test("the request stays with its own words and buttons, the newer one is counted", () => {
    for (const reviews of [[asks], [asks, { ...review, id: "r2", msgId: "m2", at: 2, ask: null, text: "also, hi" }]]) {
      const d = detailsOf(both.latest, { threads: [thread], reviews, overview });
      expect(d).toMatchObject({ requestId: "DEV:m1", text: "please run the checks", review: { id: "r1" } });
      const html = view({ card: both, details: d });
      for (const s of ["Peacock asks: run the checks", "+1 newer message", ">Do it<", ">Decline<"]) expect(html).toContain(s);
      expect(html).not.toContain("2 new messages");
    }
  });

  test("a waiting message without an ask line stays too, when the newer one has nothing to decide", () => {
    expect(detailsOf(newer, { threads: [thread], reviews: [{ ...review, ask: null }], overview })).toMatchObject({ requestId: "DEV:m1", review: { id: "r1" } });
  });
});

describe("a phone with several cards", () => {
  const three = ["a", "b", "c"].reduce((all, t) => addCard(all, { ...MSG, id: `DEV:${t}`, threadId: t }), [] as readonly PopupCard[]);

  test("shows the newest one and how many more", () => {
    expect([...onScreen(three, null, 1)]).toEqual(["c"]);
    const html = renderToStaticMarkup(<FoldedCount count={2} onExpand={noop} />);
    expect(html).toContain("2 more");
    expect(html).toContain("min-h-11");
  });
});

describe("several cards", () => {
  const many = ["a", "b", "c", "d"].reduce((all, t) => addCard(all, { ...MSG, id: `DEV:${t}`, threadId: t }), [] as readonly PopupCard[]);

  test("the newest two show, and the one being replied to is never pushed out", () => {
    expect(CARDS_MAX).toBe(2);
    expect([...onScreen(many, null)].sort()).toEqual(["c", "d"]);
    expect([...onScreen(many, "a")].sort()).toEqual(["a", "d"]);
  });

  test("closed in one tab: gone in the others and after a repeated frame", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    addKeys(CLOSED_KEY, many[0]!.keys, storage);
    expect(readKeys(CLOSED_KEY, storage)).toEqual(["DEV:a:request"]);
    expect(dropClosed(many, readKeys(CLOSED_KEY, storage)).map((c) => c.thread)).toEqual(["b", "c", "d"]);
    expect(dropClosed(many, [])).toBe(many);
  });

  test("the conversation on screen is told apart", () => {
    expect(showsThread("#/inbox?c=t%3At+1", "t 1")).toBe(true);
    expect(showsThread("#/inbox?c=w%3At+1", "t 1")).toBe(true);
    expect(showsThread("#/inbox", "t 1")).toBe(false);
    expect(showsThread("#/managers?c=t%3At+1", "t 1")).toBe(false);
  });
});

describe("the system notification", () => {
  const deps = (o: Partial<SystemDeps> = {}) => {
    const shown: { title: string; options: NotificationOptions; click: () => void }[] = [];
    const store = new Map<string, string>(), went: string[] = [];
    const d: SystemDeps = {
      front: () => false, permission: () => "granted", prefs: () => DEFAULT_PREFS, wait: async () => undefined, icon: (a) => (a ? `face:${a}` : undefined),
      storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
      show: (title, options, click) => void shown.push({ title, options, click }), go: (href) => void went.push(href), ...o,
    };
    return { d, shown, went };
  };
  const text = async () => ({ title: "Peacock wrote to Parrot", body: "hello", animal: "peacock" });

  test("name, text, face, one tag per conversation, once per message; a click opens the conversation", async () => {
    const h = deps();
    expect(await notifySystem(MSG, text, h.d)).toBe(true);
    expect(await notifySystem(MSG, text, h.d)).toBe(false);
    expect(h.shown).toMatchObject([{ title: "Peacock wrote to Parrot", options: { body: "hello", icon: "face:peacock", tag: "cm-message-t 1", silent: true } }]);
    h.shown[0]!.click();
    expect(h.went).toEqual(["#/inbox?c=t%3At+1"]);
    expect(await notifySystem({ ...MSG, id: "DEV:m2", kind: "read" }, text, h.d)).toBe(true);
  });

  test("none while this or another tab is in front, without permission, or when turned off", async () => {
    let front = true;
    const h = deps({ front: () => front });
    expect(await notifySystem(MSG, text, h.d)).toBe(false);
    front = false; // the tab behind: the one in front has said it has this message
    expect(await notifySystem(MSG, text, h.d)).toBe(false);
    expect(await notifySystem(MSG, text, deps({ permission: () => "ask" }).d)).toBe(false);
    expect(await notifySystem(MSG, text, deps({ prefs: () => ({ ...DEFAULT_PREFS, system: false }) }).d)).toBe(false);
  });

  test("the permission is read, never guessed; a plain http address says so instead of offering", () => {
    expect(permissionOf({ isSecureContext: false, Notification: { permission: "default" } })).toBe("insecure");
    expect(permissionOf({ isSecureContext: true })).toBe("unsupported");
    expect(permissionOf({ Notification: { permission: "denied" } })).toBe("blocked");
    expect(permissionOf({ Notification: { permission: "default" } })).toBe("ask");
    expect(offerFor("ask", true, noop)?.onAsk).toBe(noop);
    expect(offerFor("insecure", true, noop)).toEqual({ note: INSECURE_LINE });
    for (const p of ["granted", "blocked"] as const) expect(offerFor(p, true, noop)).toBeNull();
    expect(offerFor("ask", false, noop)).toBeNull();
  });

  test("the insecure notifications line is the shared secure-address hint, with this page's port", async () => {
    const g = globalThis as unknown as { window?: { isSecureContext?: boolean; location?: { hostname?: string; port?: string } } };
    const saved = g.window;
    const env = { isSecureContext: false, location: { hostname: "192.168.1.20", port: "5859" } };
    try {
      g.window = env;
      const fresh = await import(`../src/web/lib/peer.system.ts?secure=${Date.now()}`);
      expect(fresh.INSECURE_LINE).toBe(secureHint("notifications", env)!);
      expect(fresh.INSECURE_LINE).toContain("On the computer that runs claude-manager open http://127.0.0.1:5859;");
      expect(fresh.INSECURE_LINE).not.toContain("192.168.1.20");
      expect(fresh.INSECURE_LINE).not.toContain("over https");
    } finally {
      g.window = saved;
    }
  });
});

describe("on a page: the question about notifications, and Decline pressed twice", () => {
  const names = ["localStorage", "Notification", "isSecureContext", "fetch"] as const;
  const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  const store = new Map<string, string>(), posts: string[] = [];
  let asked = 0, restore = () => {}, root: Root | null = null;

  beforeAll(() => {
    restore = installTinyDom();
    put("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    put("isSecureContext", true);
    put("Notification", { permission: "default", requestPermission: async () => void asked++ });
    put("fetch", async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/session")) return Response.json({ token: "test-token" });
      if (init?.method === "POST") posts.push(url);
      if (url.includes("/review")) return Response.json({ items: [{ ...review, text: "run the checks" }] });
      return Response.json(url.includes("/threads") ? { threads: [thread] } : url.split("?")[0]!.endsWith("/api/peers") ? overview : {});
    });
  });
  afterEach(() => { flushSync(() => root?.unmount()); root = null; store.clear(); posts.length = 0; asked = 0; });
  afterAll(async () => {
    await Bun.sleep(20); // React's scheduled work reads `window`, so it runs before the page goes
    for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
    restore();
  });

  const show = (el: React.ReactElement) => {
    flushSync(() => root?.unmount());
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(el));
    return box;
  };

  test("asked once: closing it or pressing Turn on is remembered, also after a reload", () => {
    for (const answer of ["Dismiss notice", "Turn on"]) {
      store.clear();
      const box = show(<NotifyOffer system />);
      expect(box.textContent).toContain(OFFER_LINE());
      flushSync(() => press(box, answer));
      expect(box.textContent).toBe("");
      expect(show(<NotifyOffer system />).textContent).toBe(""); // the next card, or the same page loaded again
    }
    expect(asked).toBe(1);
    expect([...store.keys()]).toEqual(["cm.messages.offered"]);
  });

  test("nothing when notifications are off, allowed already or blocked for good", () => {
    expect(show(<NotifyOffer system={false} />).textContent).toBe("");
    for (const permission of ["granted", "denied"]) {
      put("Notification", { permission });
      expect(show(<NotifyOffer system />).textContent).toBe("");
    }
  });

  test("Decline pressed twice quickly is one request to the server", async () => {
    const box = show(<MessagePopup card={card()} showText hidden={false} replying={false} onReply={noop} onClose={noop} />);
    for (let i = 0; i < 50 && !box.textContent.includes("Decline"); i++) await Bun.sleep(10);
    press(box, "Decline");
    press(box, "Decline");
    await Bun.sleep(30);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain("reject");
  });
});

describe("Settings › Notifications › Messages", () => {
  const page = (permission: Parameters<typeof systemState>[0]) => renderToStaticMarkup(<MessageNotifyView prefs={DEFAULT_PREFS} permission={permission} onChange={noop} onAsk={noop} />);

  test("all on by default; on, off, blocked with how to unblock, plain http", () => {
    expect(parsePrefs(null)).toEqual({ popup: true, system: true, text: true });
    expect(parsePrefs('{"text":false}')).toEqual({ popup: true, system: true, text: false });
    expect(parsePrefs("not json")).toEqual(DEFAULT_PREFS);
    expect([systemState("granted", true), systemState("granted", false), systemState("ask", true), systemState("blocked", true)]).toEqual(["On", "Off", "Off", "Blocked"]);
    expect(page("blocked")).toContain("Allow Notifications for this site");
    expect(page("insecure")).not.toContain("Turn on");
    expect(page("ask")).toContain("Turn on");
    for (const id of ["message-popup", "message-system", "message-text"]) expect(page("granted")).toContain(`id="setting-${id}"`);
  });
});

describe("the tab's unread count", () => {
  const none = { working: 0, needs: 0, danger: false, unread: 0 };

  test("in the title and the icon's state while something is unread, gone once read", () => {
    expect(titleFor(tabStatus({ ...none, unread: 2 }), "cm")).toBe("(2) cm");
    expect(tabStatus({ ...none, unread: 2 })).toMatchObject({ mode: "unread", count: 2 });
    expect(titleFor(tabStatus({ ...none, needs: 1, unread: 3 }), "cm")).toBe("(3) ! 1 needs you · cm");
    expect(titleFor(tabStatus(none), "cm")).toBe("cm");
  });
});

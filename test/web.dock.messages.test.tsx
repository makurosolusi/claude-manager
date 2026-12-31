// The Messages card: the chat apps' unread numbers over the bot's part, what it says in each state, and what a click does.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { MessagesAnswer, MessagesApp } from "../src/messages/messages.apps.ts";
import { countText, type CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { badgeText, tallyOf, useMessages } from "../src/web/components/workspace.dock.messages.tsx";
import { useTelegramCard } from "../src/web/components/workspace.dock.telegram.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { forgetWindows } from "../src/web/lib/messages.window.ts";
import { dockTitles } from "../src/web/lib/workspace.layout.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const app = (id: string, name: string, badge: string | null): MessagesApp => ({ id, name, badge, count: badge && /^\d+$/.test(badge) ? Number(badge) : null });
const wa = (badge: string | null) => app("net.whatsapp.WhatsApp", "WhatsApp", badge);
const mail = (badge: string | null) => app("com.apple.mail", "Mail", badge);
const slack = (badge: string | null) => app("com.tinyspeck.slackmacgap", "Slack", badge);
const tg = (badge: string | null) => app("ru.keepcoder.Telegram", "Telegram", badge);
const discord = (badge: string | null) => app("com.hnc.Discord", "Discord", badge);
const signal = (badge: string | null) => app("org.whispersystems.signal-desktop", "Signal", badge);
const line = (badge: string | null) => app("jp.naver.line.mac", "LINE", badge);
const ok = (apps: MessagesApp[], over: Partial<MessagesAnswer> = {}): MessagesAnswer => ({ state: "ok", at: Date.now(), here: true, mac: "office", apps, ...over });
const chat = (id: number, over: object = {}) => ({ id, at: new Date(Date.now() - 60_000).toISOString(), from: "owner", kind: "message", text: "Hello bot", replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: "received", ...over });
const bot = (over: object = {}) => ({ messages: [], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" }, ...over });
const UNLINKED = bot({ linked: false, bot: null });
const LINKED = bot({ messages: [chat(1)] });
const UNSENT = bot({ messages: [chat(1), chat(2, { from: "bot", status: "dropped", text: "The report" })] });

const NAMES = ["localStorage", "sessionStorage", "fetch", "matchMedia"] as const;
const real = NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const boxes = new Map<string, string>();
let storageBlocked = false;
let touch = false;
let answer: MessagesAnswer | number | "offline" | "waits";
let botAnswer: object | number;
let posts: unknown[] = [];
/** How often the apps were read. */
let reads = 0;
let postAnswer: () => Promise<Response>;
let restore = () => {};
let root: Root | null = null;
let box: HTMLElement;
let card: CardView;
let warned: ReturnType<typeof spyOn>;

beforeAll(() => {
  restore = installTinyDom();
  const guard = () => { if (storageBlocked) throw new Error("storage blocked"); };
  const storage = { getItem: (k: string) => { guard(); return boxes.get(k) ?? null; }, setItem: (k: string, v: string) => { guard(); boxes.set(k, v); }, removeItem: (k: string) => void boxes.delete(k) };
  const put = (n: string, value: unknown) => Object.defineProperty(globalThis, n, { configurable: true, writable: true, value });
  put("localStorage", storage);
  put("sessionStorage", storage);
  put("matchMedia", () => ({ matches: touch, addEventListener() {}, removeEventListener() {} }));
  put("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/session")) return Response.json({ token: "test-only", write: true });
    if (url === "/api/messages/open") { posts.push(JSON.parse(String(init!.body))); return postAnswer(); }
    if (url === "/api/messages") {
      reads++;
      if (answer === "offline") throw new TypeError("Failed to fetch");
      if (answer === "waits") return new Promise<Response>(() => {});
      return typeof answer === "number" ? Response.json({ error: "broken" }, { status: answer }) : Response.json(answer);
    }
    if (answer === "offline") throw new TypeError("Failed to fetch");
    if (url === "/api/chats") return Response.json({ error: "Only the owner can do this.", code: "agent" }, { status: 403 }); // the card without his Telegram conversations; with them: web.chat.card.card.test.tsx
    return typeof botAnswer === "number" ? Response.json({ error: "broken" }, { status: botAnswer }) : Response.json(botAnswer);
  });
});
beforeEach(() => {
  boxes.clear(); storageBlocked = false; touch = false; answer = ok([]); botAnswer = UNLINKED; posts = []; reads = 0;
  postAnswer = async () => Response.json({ ok: true });
  resetSession(); forgetWindows();
  warned = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { close(); resetStore(); setCurrentLang("en"); warned.mockRestore(); });
afterAll(async () => {
  await Bun.sleep(20);
  restore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
});

function Card() { card = useTelegramCard(true); return <>{card.body}</>; }
const settle = async () => { await Bun.sleep(10); flushSync(() => {}); };
async function open(a: typeof answer, b: typeof botAnswer = botAnswer) {
  answer = a; botAnswer = b;
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<Card />));
  await settle();
}
function close() { flushSync(() => root?.unmount()); root = null; }
/** The same page some time later: the store keeps what was read. */
async function later(a: typeof answer) { close(); await open(a); }
const click = (text: string) => flushSync(() => press(box, text));
const said = () => box.textContent!;
const rows = (): string[] => [...markupOf(box).matchAll(/class="min-w-0 flex-auto truncate text-sm">([^<]*)</g)].map((m) => m[1]!);
const count = () => card.count && countText(card.count);

test("the card's title in both languages", () => {
  expect(dockTitles().telegram).toBe("Messages");
  setCurrentLang("id");
  expect(dockTitles().telegram).toBe("Pesan");
});

describe("the numbers", () => {
  test("the closed card names who wrote, most first, in the warning tone", async () => {
    const apps = [discord(null), mail(""), slack("•"), wa("3"), tg("12")];
    await open(ok(apps));
    expect([card.meta, count(), card.warn, card.count?.warn]).toEqual(["Telegram 12 · WhatsApp 3 · Slack", "15+", true, true]);
    setCurrentLang("id");
    await later(ok(apps));
    expect(card.meta).toBe("Telegram 12 · WhatsApp 3 · Slack");
    setCurrentLang("en");
    await later(ok([wa("5"), tg("4"), slack("3"), discord("2"), mail("1")]));
    expect(card.meta).toBe("WhatsApp 5 · Telegram 4 · Slack 3 · +2");
    await later(ok([wa("3"), slack("99+")]));
    expect(card.meta).toBe("Slack 99+ · WhatsApp 3");
  });

  test("a hidden app is not named on the closed card, and what the bot could not send stays after the apps", async () => {
    boxes.set("cm-messages-hidden", tg("").id);
    await open(ok([wa("3"), tg("12"), slack("2")]), UNSENT);
    expect([card.meta, count()]).toEqual(["WhatsApp 3 · Slack 2 · 1 message could not be sent", "5"]);
    await later(ok([tg("12")]));
    expect([card.meta, card.warn]).toEqual(["1 message could not be sent", false]);
  });

  test("nothing unread: the quiet words, without the warning tone", async () => {
    await open(ok([wa(""), tg("")]));
    expect([card.meta, count(), card.warn]).toEqual(["No unread badge", undefined, false]);
    setCurrentLang("id");
    await later(ok([wa(""), tg("")]));
    expect(card.meta).toBe("Tidak ada tanda baru");
  });

  test("apps of an equal rank keep the order of the list of chat apps, the others follow by name", () => {
    const apps = [app("com.example.b", "Bee", ""), app("com.example.a", "Ant", ""), mail(""), discord(null), tg(""), wa(null), slack("1")];
    expect(tallyOf(apps, []).rows.map((a) => a.name)).toEqual(["Slack", "WhatsApp", "Telegram", "Discord", "Mail", "Ant", "Bee"]);
  });

  test("the sum of the counts, unread apps first by number", async () => {
    await open(ok([slack(""), wa("3"), mail("12")]));
    expect(rows()).toEqual(["Mail", "WhatsApp", "Slack"]);
    expect([count(), card.meta]).toEqual(["15", "Mail 12 · WhatsApp 3"]);
    expect(said()).toContain("Slack" + "No unread badge");
    expect([card.facts.content, card.facts.still, card.facts.loading]).toEqual([true, false, false]);
  });

  test("what each badge says, in both languages", () => {
    const five = [wa("3"), slack("99+"), slack("•"), slack(""), slack(null), { ...slack("0"), count: 0 }];
    expect(five.map(badgeText)).toEqual(["3 unread", "99+ unread", "New messages", "No unread badge", "Couldn't be read", "No unread badge"]);
    setCurrentLang("id");
    expect(five.map(badgeText)).toEqual(["3 belum dibaca", "99+ belum dibaca", "Ada pesan baru", "Tidak ada tanda baru", "Belum diketahui", "Tidak ada tanda baru"]);
  });

  test("a badge without a number stands among the unread ones", () => {
    expect(tallyOf([slack(""), wa("3"), tg("•"), mail("99+")], []).rows.map((a) => a.name)).toEqual(["Mail", "WhatsApp", "Telegram", "Slack"]);
  });

  test("an app that could not be read makes the sum a lower bound", async () => {
    await open(ok([wa("3"), tg(null)]));
    expect([count(), card.meta]).toEqual(["3+", "WhatsApp 3"]);
    expect(said()).toContain("TelegramCouldn't be read"); // a single one in a good reading keeps its words
    await later(ok([wa("3"), slack("99+")]));
    expect(count()).toBe("3+");
  });

  test("no number where none was read, and never a zero", async () => {
    await open(ok([tg(null)]));
    expect([count(), card.meta]).toEqual([undefined, "Couldn't be read"]);
    await later(ok([slack("•"), wa("")]));
    expect([count(), card.meta, card.warn]).toEqual([undefined, "Slack", true]);
    await later(ok([wa(""), { ...slack("0"), count: 0 }]));
    expect([count(), card.meta, card.facts.still]).toEqual([undefined, "No unread badge", true]);
    expect(said()).not.toMatch(/\b0 unread/);
  });

  test("a number past 999", async () => {
    await open(ok([mail("12345")]));
    expect([count(), card.meta]).toEqual(["999+", "Mail 12,345"]);
  });
});

describe("hiding an app", () => {
  /** What took the focus, by its text. */
  let focused: string[] = [];
  const proto = () => Object.getPrototypeOf(tinyBox()) as { focus?: () => void };
  beforeEach(() => { focused = []; proto().focus = function (this: HTMLElement) { focused.push(this.textContent!); }; });
  afterEach(() => { delete proto().focus; });
  const hideRow = (name: string) => {
    const find = (n: Node): Node | undefined => (n.nodeName === "LI" && n.textContent!.includes(name) ? n : [...n.childNodes].map(find).find(Boolean));
    flushSync(() => press(find(box) as HTMLElement, "Hide"));
  };

  test("it does not count, comes back with one press, and is not told once it stopped running", async () => {
    await open(ok([slack(""), wa("3"), mail("12")]));
    click("Hide"); // the first row's: Mail
    expect(rows()).toEqual(["WhatsApp", "Slack"]);
    expect([count(), said().includes("1 hidden")]).toEqual(["3", true]);
    await later(ok([wa("3"), mail("12")]));
    expect(rows()).toEqual(["WhatsApp"]);
    await later(ok([wa("3")]));
    expect(said()).not.toContain("hidden");
    await later(ok([wa("3"), mail("12")]));
    click("1 hidden · Show");
    expect([rows(), count(), said().includes("hidden")]).toEqual([["Mail", "WhatsApp"], "15", false]);
  });

  test("a hidden app that cannot be read does not make the sum a lower bound", () => {
    expect(tallyOf([wa("3"), tg(null)], [tg(null).id])).toMatchObject({ sum: 3, least: false, hidden: [tg(null).id] });
  });

  test("all hidden: only the line that brings them back", async () => {
    await open(ok([mail("12")]));
    click("Hide");
    expect([rows(), count(), said().includes("1 hidden"), said().includes("No chat app")]).toEqual([[], undefined, true, false]);
  });

  test("blocked storage only loses the memory", async () => {
    storageBlocked = true;
    await open(ok([wa("3"), mail("12")]));
    click("Hide");
    expect(rows()).toEqual(["WhatsApp"]);
    click("1 hidden · Show");
    expect(rows()).toEqual(["Mail", "WhatsApp"]);
    storageBlocked = false;
    click("Hide"); // written again: nothing is left over for the next test
    click("1 hidden · Show");
  });

  test("the line says that it brings them back, in both languages", async () => {
    await open(ok([wa("3"), mail("12")]));
    click("Hide");
    expect(said()).toContain("1 hidden · Show");
    expect(markupOf(box)).not.toContain("Show again");
    setCurrentLang("id");
    await later(ok([wa("3"), mail("12")]));
    expect(said()).toContain("1 disembunyikan · Tampilkan");
  });

  test("the focus goes to the next row, else the one before, else the line that brings them back, then to the first row back", async () => {
    await open(ok([mail("12"), wa("3"), signal("")], { here: false }));
    hideRow("WhatsApp");
    expect(focused).toEqual(["SSignalNo unread badgeOpen it on office"]);
    hideRow("Signal");
    expect(focused.at(-1)).toBe("MMail12 unread");
    hideRow("Mail");
    expect(focused.at(-1)).toBe("3 hidden · Show");
    click("3 hidden · Show");
    expect(focused.at(-1)).toBe("MMail12 unread");
    hideRow("WhatsApp");
    click("1 hidden · Show");
    expect(focused.at(-1)).toBe("WWhatsApp3 unread");
    const before = focused.length;
    flushSync(() => root!.render(<Card />));
    expect(focused).toHaveLength(before); // a later draw takes no focus
  });

  test("a row that comes back on another page is turned to", async () => {
    await open(ok(Array.from({ length: 6 }, (_, n) => app(`com.example.${n}`, `App ${n}`, String(9 - n)))));
    click("Next page");
    hideRow("App 5"); // the only row of its page
    expect(focused).toEqual(["AApp 45 unread"]);
    click("1 hidden · Show");
    expect([rows(), focused.at(-1)]).toEqual([["App 5"], "AApp 54 unread"]);
  });
});

describe("the states, with the bot not linked, linked and with an unsent message", () => {
  const at = new Date(new Date().setHours(14, 2, 0, 0)).getTime();
  const states: [string, MessagesAnswer, string, string][] = [
    ["off", ok([], { state: "off", at: null }), "The numbers show while Mouse & keyboard is on.Open Mouse & keyboard", "Angka pesan terlihat saat Mouse dan keyboard menyala.Buka Mouse dan keyboard"],
    ["permission", ok([wa(null)], { state: "permission", at }), "This Mac doesn't allow reading the numbers yet.Open the permission", "Mac ini belum mengizinkan angka pesan dibaca.Buka izinnya"],
    ["failed after a good one", ok([wa(null)], { state: "failed", at }), "Not known since 14:02.", "Tidak diketahui sejak 14"],
    ["failed from the start", ok([], { state: "failed", at: null }), "Not read yet.", "Belum terbaca."],
    ["no app runs", ok([]), "No chat app is running on this Mac.", "Tidak ada aplikasi chat yang berjalan di Mac ini."],
  ];
  const bots: [string, object, string, string][] = [["not linked", UNLINKED, "Your agents can also reach you in Telegram. Set up", "Kabar dari agent juga bisa masuk ke Telegram Anda. Siapkan"], ["linked", LINKED, "Hello bot", "Hello bot"], ["unsent", UNSENT, "1 message could not be sent", "1 pesan tidak terkirim"]];
  for (const [state, a, en, id] of states) for (const [name, b, botEn, botId] of bots) {
    test(`${state}, the bot ${name}`, async () => {
      await open(a, b);
      for (const words of [en, botEn]) expect(said()).toContain(words);
      expect(said().includes("claude-manager on Telegram")).toBe(b !== UNLINKED);
      expect(said()).not.toMatch(/Couldn't be read|The Telegram bot is not linked/);
      expect(markupOf(box).includes('href="#/desktop"')).toBe(state === "off" || state === "permission");
      const why = a.state === "failed" ? "Couldn't be read" : a.state === "permission" ? "Needs a permission" : "";
      expect(/^(Couldn't be read|Needs a permission)?/.exec(card.meta!)![0]).toBe(why);
      if (name === "unsent") expect(card.meta).toBe(why ? `${why} · 1 message could not be sent` : "1 message could not be sent");
      expect(count()).toBe(name === "unsent" ? "1" : undefined);
      setCurrentLang("id");
      await later(a);
      for (const words of [id, botId]) expect(said()).toContain(words);
      expect(said().includes("claude-manager di Telegram")).toBe(b !== UNLINKED);
    });
  }

  test("no permission: the known apps stay in their order, with nothing at the right", async () => {
    await open(ok([mail(null), discord(null), tg(null), wa(null)], { state: "permission", at }));
    expect(rows()).toEqual(["WhatsApp", "Telegram", "Discord", "Mail"]);
    expect(said()).toContain("WWhatsAppHideTTelegramHideDDiscordHideMMailHide"); // "Hide": each row's closed menu
  });

  test("the bot is not linked: one line with the way to link it; without chat apps the empty state as before", async () => {
    await open(ok([wa("3")]), UNLINKED);
    expect(/<A [^>]*>Set up</.exec(markupOf(box))![0]).toContain('href="#/settings');
    expect(markupOf(box)).not.toContain("<H3");
    await later(ok([], { state: "unsupported", at: null }));
    expect(said()).toBe("The Telegram bot is not linkedSet up");
  });

  test("the closed card never says that his Telegram is not linked while it is about chat apps", async () => {
    for (const [a, words] of [[ok([], { state: "off", at: null }), "The numbers show while Mouse & keyboard is on."], [ok([]), "No chat app is running on this Mac."]] as const) {
      await open(a, UNLINKED);
      expect([card.meta, card.warn]).toEqual([words, false]);
      close(); resetStore();
    }
  });

  for (const [lang, permission, noApps] of [
    ["en", "office doesn't allow reading the numbers yet.", "No chat app is running on office."],
    ["id", "Mac office belum mengizinkan angka pesan dibaca.", "Tidak ada aplikasi chat yang berjalan di Mac office."],
  ] as const) {
    test(`from another computer the words name the Mac that the dashboard runs on (${lang})`, async () => {
      setCurrentLang(lang);
      await open(ok([wa(null)], { state: "permission", at, here: false }), UNLINKED);
      expect(said()).toContain(permission);
      await later(ok([], { here: false }));
      expect(said()).toContain(noApps);
      expect(card.meta).toBe(noApps);
      expect(said()).not.toMatch(/this Mac|Mac ini/i);
    });
  }

  test("a reading of another day is told with its date", async () => {
    await open(ok([wa(null)], { state: "failed", at: new Date(2026, 0, 5, 14, 2).getTime() }));
    expect(said()).toMatch(/Not known since .*5.*14:02\./);
  });

  test("not for this computer, or not for this page: the card is the bot's alone, as before", async () => {
    for (const a of [ok([], { state: "unsupported", at: null }), 403]) {
      await open(a, LINKED);
      expect(said()).not.toMatch(/chat app|claude-manager on Telegram|Couldn't check/);
      expect(card.meta).toContain("Hello bot");
      expect(card.facts.fail).toBeNull();
      close(); resetStore();
    }
  });

  test("who only uses the bot is asked nothing on the closed card", async () => {
    await open(ok([], { state: "off", at: null }), LINKED);
    expect(card.meta).toContain("Hello bot");
    expect(card.facts.still).toBe(true);
  });

  test("unread messages and an unsent one stand side by side", async () => {
    await open(ok([wa("3")]), UNSENT);
    expect([count(), card.meta]).toEqual(["3", "WhatsApp 3 · 1 message could not be sent"]);
  });
});

describe("apps on his other Mac", () => {
  const at = new Date(new Date().setHours(14, 5, 0, 0)).getTime();
  let reread = async () => {};
  function Reader() { reread = useMessages(true).reload; return null; }
  const far = (a: MessagesApp, since: number | null = null, name = "air-malik"): MessagesApp => ({ ...a, from: { name, since } });
  const titleOf = (name: string) => new RegExp(`title="([^"]*${name}[^"]*)"`).exec(markupOf(box))?.[1];

  test("a second line says on which Mac, and a fresh number counts", async () => {
    await open(ok([wa("3"), far(tg("2"))]));
    expect([count(), card.meta, card.warn]).toEqual(["5", "WhatsApp 3 · Telegram 2", true]);
    expect(said()).toContain("Telegram2 unreadon air-malik");
    expect(said().match(/on air-malik/g)).toHaveLength(1);
    setCurrentLang("id");
    await later(ok([wa("3"), far(tg("2"))]));
    expect(said()).toContain("Telegram2 belum dibacadi air-malik");
  });

  test("an old number stays, quiet and with its time, and counts nowhere", async () => {
    await open(ok([wa("3"), far(tg("2"), at)]));
    expect([count(), card.meta]).toEqual(["3", "WhatsApp 3"]);
    expect(said()).toContain("Telegram2 unreadon air-malik · as of 14:05");
    expect(/<SPAN class="([^"]*)">2 unread</.exec(markupOf(box))![1]).toContain("text-muted-foreground");
    await later(ok([far(tg("2"), at), far(slack("99+"), at)]));
    expect([count(), card.meta, card.warn, card.facts.still]).toEqual([undefined, "At 14:05: Slack 99+ · Telegram 2", false, true]);
    setCurrentLang("id");
    await later(ok([far(tg("2"), at)]));
    expect(said()).toContain("di air-malik · per 14:05");
    expect(card.meta).toBe("Per 14:05: Telegram 2");
    await later(ok([far(tg(""), at)]));
    expect(card.meta).toBe("Tidak ada tanda baru");
  });

  test("the closed card tells old numbers only while nothing fresh is there: three names, the oldest time", async () => {
    await open(ok([far(wa("5"), at), far(tg(""), at), slack("2")]));
    expect(card.meta).toBe("Slack 2");
    await later(ok([far(wa("5"), at), far(tg(""), at)]));
    expect([card.meta, card.warn]).toEqual(["At 14:05: WhatsApp 5", false]);
    await later(ok([far(wa("5"), at), far(tg("4"), at - 60_000), far(slack("•"), at), far(mail("1"), at)]));
    expect(card.meta).toBe("At 14:04: WhatsApp 5 · Telegram 4 · Mail 1 · +1");
  });

  const messages = app("com.apple.MobileSMS", "Messages", "1");
  /** A row is read as name, number, second line; "Hide" is its closed menu. */
  const says = (...rows: string[]) => { for (const row of rows) expect(said()).toContain(row); };

  test("from another computer every row says which Mac is meant", async () => {
    await open(ok([messages, slack("2"), far(wa("3"))], { here: false }));
    says("Messages1 unreadOpen it on office", "Slack2 unreadon office", "WhatsApp3 unreadon air-malik");
    expect(markupOf(box)).toContain('title="Open Slack · on office"');
    expect(markupOf(box)).toContain('aria-label="Open Slack · 2 unread · on office"');
    setCurrentLang("id");
    await later(ok([messages, slack("2"), far(wa("3"))], { here: false }));
    expect(said()).toContain("Buka di Mac office");
    expect(said()).toContain("di office");
    expect(said()).not.toContain("Mac Mac");
  });

  test("on the Mac itself its own rows say no Mac", async () => {
    await open(ok([messages, slack("2"), far(wa("3"))]));
    says("Messages1 unreadHide", "Slack2 unreadHide", "WhatsApp3 unreadon air-malik");
  });

  test("from another computer with no other Mac, a row with a web page has no second line", async () => {
    await open(ok([messages, slack("2")], { here: false }));
    says("Messages1 unreadOpen it on office", "Slack2 unreadHide");
  });

  test("an answer without the Mac's name says just \"Mac\"", async () => {
    const { mac: _, ...kept } = ok([messages, slack("2"), far(wa("3"))], { here: false });
    await open(kept as MessagesAnswer);
    says("Messages1 unreadOpen it on the Mac", "Slack2 unreadon the Mac");
    setCurrentLang("id");
    await later(kept as MessagesAnswer);
    says("Messages1 belum dibacaBuka di Mac", "Slack2 belum dibacadi Mac");
    expect(said()).not.toMatch(/undefined|Mac Mac|  /);
  });

  test("an old number of another day is told with its date", async () => {
    await open(ok([far(tg("2"), new Date(2026, 0, 5, 14, 5).getTime())]));
    expect(said()).toMatch(/on air-malik · as of .*5.*14:05/);
  });

  test("a dot stays a dot", async () => {
    await open(ok([far(slack("•"))]));
    expect([card.meta, count(), said().includes("New messages")]).toEqual(["Slack", undefined, true]);
  });

  test("this Mac's own line stays above the other's rows, with its button", async () => {
    for (const [state, line, closed] of [["permission", "This Mac doesn't allow reading the numbers yet.Open the permission", "Needs a permission"], ["off", "The numbers show while Mouse & keyboard is on.Open Mouse & keyboard", "No unread badge"], ["failed", "Not read yet.", "Couldn't be read"], ["unsupported", "", "No unread badge"]] as const) {
      await open(ok([far(tg("2"))], { state, at: null }));
      expect(said()).toStartWith(`${line}TTelegram2 unreadon air-malik`);
      expect([rows(), count(), card.meta]).toEqual([["Telegram"], "2", "Telegram 2"]);
      expect(said()).toContain("Your agents can also reach you in Telegram."); // the one line, not the big empty state
      await later(ok([far(tg(""))], { state, at: null }));
      expect(card.meta).toBe(closed);
      close(); resetStore();
    }
  });

  test("own apps nobody may read stay silent, the other Mac's keep their words", async () => {
    await open(ok([wa(null), far(tg(null))], { state: "permission", at: null }));
    expect(said()).toContain("WWhatsAppHideTTelegramCouldn't be readon air-malik");
  });

  test("a click opens the web page, never the app on this Mac, and its label says so", async () => {
    const opened: { closed: boolean; opener: unknown; location: { href: string }; focus: () => void }[] = [];
    (window as unknown as { open: unknown }).open = () => { opened.push({ closed: false, opener: 1, location: { href: "" }, focus() {} }); return opened.at(-1); };
    try {
      await open(ok([far(tg("2"), at), far(signal("1"))]));
      expect(titleOf("Telegram")).toBe("Open Telegram · on air-malik · as of 14:05");
      click("Open Telegram · 2 unread · on air-malik · as of 14:05");
      expect([opened.map((w) => w.location.href), posts]).toEqual([["https://web.telegram.org"], []]);
      expect(titleOf("Telegram")).toBe("Telegram · Open again · on air-malik · as of 14:05");
      expect(titleOf("Signal")).toBe("Signal · on air-malik");
      expect(markupOf(box).match(/lucide-chevron-right/g)).toHaveLength(1);
    } finally {
      delete (window as unknown as { open?: unknown }).open;
    }
  });

  test("its icon is not asked for", async () => {
    await open(ok([wa("3"), far(tg("2"))]));
    expect(markupOf(box).match(/\/api\/messages\/icon/g)).toHaveLength(1);
    expect(said()).toContain("TTelegram");
  });

  test("an icon the other Mac gave is asked for, also when it comes on a later read", async () => {
    await open(ok([far(tg("2"))]));
    const other = createRoot(tinyBox());
    flushSync(() => other.render(<Reader />));
    await settle();
    expect(markupOf(box)).not.toContain("/api/messages/icon");
    answer = ok([{ ...tg("2"), from: { name: "air-malik", since: null, icon: true } }]);
    await reread();
    await settle();
    flushSync(() => other.unmount());
    expect(markupOf(box)).toContain("/api/messages/icon?id=ru.keepcoder.Telegram");
  });

  test("a number that gets old while he looks changes the words, not the row or its place", async () => {
    const buttons = (n: Node): Node[] => [...(n.nodeName === "BUTTON" && n.textContent!.includes("Telegram") ? [n] : []), ...[...n.childNodes].flatMap(buttons)];
    await open(ok([wa("3"), far(tg("12"))]));
    const other = createRoot(tinyBox());
    flushSync(() => other.render(<Reader />));
    await settle();
    const before = buttons(box)[0];
    answer = ok([wa("3"), far(tg("12"), at)]);
    await reread();
    await settle();
    flushSync(() => other.unmount());
    expect(said()).toContain("on air-malik · as of 14:05");
    expect([buttons(box)[0] === before, rows()]).toEqual([true, ["Telegram", "WhatsApp"]]);
  });

  test("a Mac's name is plain text, and a long one is whole in the title", async () => {
    const name = `<b>"${"x".repeat(54)}"`;
    await open(ok([far(tg("2"), at, name)]));
    expect(said()).toContain(`on ${name} · as of 14:05`);
    expect(markupOf(box)).not.toMatch(/<B>/);
    expect(markupOf(box)).toContain(`title="Open Telegram · on ${name} · as of 14:05"`);
  });

  test("the same app on two other Macs is two rows, hidden together", async () => {
    await open(ok([far(tg("2")), far(tg("1"), null, "mini"), wa("")]));
    expect(rows()).toEqual(["Telegram", "Telegram", "WhatsApp"]);
    click("Hide");
    expect(rows()).toEqual(["WhatsApp"]);
  });
});

describe("the read", () => {
  test("one extra read 3 s after the card opens, and none once it is gone", async () => {
    // Only the timers of 3 s are held back, to be fired here; all others run as they do.
    const held = new Map<unknown, () => void>();
    const { setTimeout: set, clearTimeout: clear } = globalThis;
    const setSpy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if (ms !== 3000) return set(fn, ms);
      const id = {};
      held.set(id, fn);
      return id;
    }) as never);
    const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation(((id: never) => { if (!held.delete(id)) clear(id); }) as never);
    try {
      await open(ok([]));
      expect([reads, held.size]).toEqual([1, 1]);
      for (const [id, fn] of held) { held.delete(id); fn(); }
      await settle();
      expect([reads, held.size]).toEqual([2, 0]);
      close(); resetStore();
      await open(ok([]));
      close();
      expect(held.size).toBe(0);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  test("until it landed the card says nothing about messages", async () => {
    await open("waits", LINKED);
    expect([card.facts.loading, card.unread]).toEqual([true, "Not checked yet"]);
    expect(said()).not.toMatch(/chat app/);
  });

  test("a refused read keeps the last rows and says they may be old", async () => {
    await open(ok([wa("3")]), LINKED);
    await later(500);
    expect(said()).toContain("Couldn't check your chat apps. This may be old.");
    expect(rows()).toEqual(["WhatsApp"]);
    expect([count(), card.facts.fail, card.meta!.includes("Hello bot"), card.meta!.includes("WhatsApp")]).toEqual([undefined, null, true, false]);
    answer = ok([wa("4")]);
    click("Try again");
    await settle();
    expect([count(), said().includes("Couldn't check")]).toEqual(["4", false]);
  });

  test("offline: the rows stay, and the column says why", async () => {
    await open(ok([wa("3")]), LINKED);
    await later("offline");
    expect([rows(), count(), card.facts.fail?.offline]).toEqual([["WhatsApp"], undefined, true]);
    expect(said()).not.toContain("Couldn't check");
    expect(card.meta).toContain("Hello bot");
    expect(card.meta).not.toContain("WhatsApp");
    expect(card.warn).toBe(false);
  });

  test("one failed half leaves the other's news on the closed card, and keeps its own notice inside", async () => {
    await open(ok([wa("3")]), 500);
    expect([card.facts.fail, count(), card.meta]).toEqual([null, "3", "WhatsApp 3"]);
    expect(said()).toContain("Couldn't load Telegram");
    close(); resetStore();
    await open(500, UNSENT);
    expect([card.facts.fail, count(), card.meta]).toEqual([null, "1", "1 message could not be sent"]);
    expect(said()).toContain("Couldn't check your chat apps");
  });

  test("the failed half's old number is not told beside the other's news", async () => {
    await open(ok([wa("3")]), UNSENT);
    await later(500);
    expect([card.facts.fail, count(), card.meta]).toEqual([null, "1", "1 message could not be sent"]);
    close(); resetStore();
    await open(ok([wa("3")]), UNSENT);
    close(); await open(ok([wa("4")]), 500);
    expect([card.facts.fail, count(), card.meta]).toEqual([null, "4", "WhatsApp 4"]);
  });

  test("the closed card couldn't check when neither half has anything current", async () => {
    for (const [a, b] of [[500, 500], [500, UNLINKED], [ok([]), 500], [403, 500]] as const) {
      await open(a, b);
      expect([card.facts.fail?.offline, count()]).toEqual([false, undefined]);
      close(); resetStore();
    }
  });
});

describe("a click", () => {
  const WHATSAPP = "WWhatsApp3 unread";
  class Fake { closed = false; opener: unknown = 1; focused = 0; location = { href: "" }; focus() { this.focused++; } }
  let made: Fake[] = [];
  let blocks = false;
  beforeEach(() => {
    made = []; blocks = false;
    (window as unknown as { open: unknown }).open = () => { if (blocks) return null; made.push(new Fake()); return made.at(-1); };
  });
  afterEach(() => { delete (window as unknown as { open?: unknown }).open; });

  test("on the Mac brings the app forward, once for two quick clicks", async () => {
    await open(ok([wa("3")]));
    click(WHATSAPP); click(WHATSAPP);
    await settle();
    expect([posts, made.length]).toEqual([[{ id: "net.whatsapp.WhatsApp" }], 0]);
    click(WHATSAPP);
    await settle();
    expect(posts).toHaveLength(2);
  });

  test("a refusal is told at the row and goes with the next good click", async () => {
    postAnswer = async () => Response.json({ error: "open exited with 1" }, { status: 502 });
    await open(ok([wa("3")]));
    click(WHATSAPP);
    await settle();
    expect(said()).toContain("Couldn't open WhatsApp. Try again");
    expect(said()).not.toContain("on the Mac itself");
    expect(warned.mock.calls).toEqual([["messages card: opening an app failed: open exited with 1"]]);
    click("Try again");
    await settle();
    expect([posts.length, said().includes("Couldn't open")]).toEqual([2, true]);
    postAnswer = async () => Response.json({ ok: true });
    click("Try again");
    await settle();
    expect([posts.length, said().includes("Couldn't open")]).toEqual([3, false]);
  });

  test("a row that opens something ends with a chevron, one that opens nothing has none", async () => {
    const chevrons = () => markupOf(box).match(/lucide-chevron-right/g)?.length ?? 0;
    await open(ok([wa("3"), signal("2")], { here: false }));
    expect(chevrons()).toBe(1);
    touch = true;
    await later(ok([wa("3"), line("1"), signal("2")], { here: false }));
    expect(chevrons()).toBe(2);
    await later(ok([wa("3"), signal("2")]));
    expect(chevrons()).toBe(2);
  });

  test("the chevron is part of what opens the app and never fades, the menu's button is not", async () => {
    await open(ok([wa("3")]));
    const main = (n: Node): HTMLElement | undefined => (n.nodeName === "BUTTON" && (n as HTMLElement).getAttribute("title") === "WhatsApp" ? n as HTMLElement : [...n.childNodes].map(main).find(Boolean));
    const inside = markupOf(main(box)!);
    expect(inside).not.toContain("Actions for");
    expect(/<svg [^>]*lucide-chevron-right[^>]*>/i.exec(inside)![0]).not.toMatch(/opacity|absolute/);
  });

  test("the letter stands until the app's icon has loaded, and stays where that fails", async () => {
    await open(ok([wa("3"), app("a b&c", "Bee", "2")]));
    const pictures = (n: Node): Element[] => [...(n.nodeName === "IMG" ? [n as Element] : []), ...[...n.childNodes].flatMap(pictures)];
    const tell = (at: number, what: "onLoad" | "onError") => {
      const props = Object.entries(pictures(box)[at]!).find(([k]) => k.startsWith("__reactProps$"))![1] as Record<string, () => void>;
      flushSync(() => props[what]!());
    };
    expect(pictures(box).map((p) => p.getAttribute("src"))).toEqual(["/api/messages/icon?id=net.whatsapp.WhatsApp", "/api/messages/icon?id=a%20b%26c"]);
    expect(said()).toMatch(/WWhatsApp.*BBee/);
    tell(1, "onError");
    tell(0, "onLoad");
    expect(said()).toMatch(/^WhatsApp.*BBee/);
    expect(pictures(box)).toHaveLength(1);
  });

  test("elsewhere on a computer opens one small window, brought forward by the next click", async () => {
    await open(ok([wa("3")], { here: false }));
    expect(markupOf(box)).not.toContain("Open again");
    click(WHATSAPP);
    click("WWhatsApp3 unreadOpen again");
    expect([made.length, made[0]!.focused, made[0]!.opener, made[0]!.location.href, posts.length]).toEqual([1, 1, null, "https://web.whatsapp.com", 0]);
    expect(markupOf(box)).toContain('title="WhatsApp"');
    made[0]!.closed = true; // WhatsApp cuts the reference as it loads
    click("WWhatsApp3 unreadOpen again"); // the button's name holds it
    expect(made).toHaveLength(1);
    setCurrentLang("id");
    await later(ok([wa("3")], { here: false }));
    expect(said()).toContain("WhatsApp3 belum dibacaBuka lagi");
    setCurrentLang("en");
    await later(ok([wa("3")]));
    expect(said()).not.toContain("Open again");
  });

  test("a blocked window is told with a plain link", async () => {
    blocks = true;
    await open(ok([wa("3")], { here: false }));
    click(WHATSAPP);
    expect(said()).toContain("Your browser blocked the window. Open WhatsApp");
    expect(markupOf(box)).toMatch(/<A [^>]*href="https:\/\/web\.whatsapp\.com"/);
    blocks = false;
    click(WHATSAPP);
    expect(said()).not.toContain("blocked");
  });

  test("on a touch screen the row is a link: the phone's app, else the web page in a new tab", async () => {
    touch = true;
    await open(ok([wa("3"), mail("2"), line("1"), signal("")], { here: false }));
    const html = markupOf(box);
    expect(html).toMatch(/<A [^>]*href="whatsapp:\/\/"[^>]*>/);
    expect(/<A [^>]*href="whatsapp:\/\/"[^>]*>/.exec(html)![0]).not.toContain("_blank");
    expect(/<A [^>]*href="https:\/\/www\.icloud\.com\/mail"[^>]*>/.exec(html)![0]).toContain('target="_blank"');
    expect(html).toContain('href="https://line.me/R/nv/chat"');
    expect(said()).toContain("SignalNo unread badgeOpen it on office");
  });

  test("an app without an address elsewhere is no button", async () => {
    await open(ok([signal("2"), app("com.example.chat", "Example", "1")], { here: false }));
    expect(said().match(/Open it on office/g)).toHaveLength(2);
    expect(() => click("SSignal2 unreadOpen it on office")).toThrow();
    close();
    await open(ok([signal("2")]));
    expect(said()).not.toContain("Open it on");
  });
});

test("many apps go on pages of five, and a long or empty name keeps its row", async () => {
  const long = "A chat app with a name that goes on and on ".repeat(4).trim();
  await open(ok([app("com.example.long", long, "30"), app("com.example.none", " ", "29"), ...Array.from({ length: 18 }, (_, n) => app(`com.example.${n}`, `App ${n}`, ""))]));
  expect(rows()).toHaveLength(5);
  expect(rows().slice(0, 2)).toEqual([long, "com.example.none"]);
  expect(said()).toContain("1–5 of 20");
  expect(markupOf(box)).toContain(`title="${long}"`);
});

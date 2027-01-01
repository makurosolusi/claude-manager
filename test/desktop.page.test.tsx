import { afterEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { type AskDetail, DESKTOP_ID, type DesktopStatus } from "../src/desktop/desktop.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { desktopApiDeps, desktopModule } from "../src/server/desktop.api.ts";
import type { DesktopBroker, DesktopView } from "../src/server/desktop.broker.ts";
import { detailLine } from "../src/server/desktop.say.ts";
import { BrowserCanvas } from "../src/web/components/browser.canvas.lazy.tsx";
import { DesktopPicture } from "../src/web/components/desktop.stage.tsx";
import { DesktopScreen } from "../src/web/pages/desktop.page.tsx";
import { awaitRead } from "../src/web/lib/api.store.ts";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { createDesktopStore, SAY } from "../src/web/lib/desktop.ts";
import { fmtClock } from "../src/web/lib/format.ts";
import type { SocketLike } from "../src/web/lib/managers.socket.ts";
import { decoderFor, forgetDecoders } from "../src/web/lib/use.browser.canvas.ts";
import { useTempHome } from "./test.home.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// The Desktop page's own requests against the real route, with only the broker faked.

useTempHome();
const TOKEN = "qa-token";
const off: DesktopView = { state: "off", grants: { ax: false, screen: false }, lost: null, hint: null, user: null, since: null, queue: [], action: null, ask: null, notDone: null, seen: null, halted: null, behind: null, away: null };
const saved = { fetch: globalThis.fetch, warn: console.warn, broker: desktopApiDeps.broker };

afterEach(() => {
  globalThis.fetch = saved.fetch;
  console.warn = saved.warn;
  desktopApiDeps.broker = saved.broker;
  setCurrentLang("en");
});

const screen = (status: Partial<DesktopStatus>) => {
  setCurrentLang("id");
  const view = { status: { ...off, canAnswer: false, canWatch: false, ...status }, stale: false, old: false, pending: new Set(), opened: null, note: null, setupError: null } as never;
  return renderToStaticMarkup(<DesktopScreen view={view} run={() => {}} now={0} />);
};

test("permissions that macOS kept are not called removed", () => {
  const html = screen({ hint: "reset-failed" });
  expect(html).toContain("macOS masih menyimpan izinnya");
  // The closed Turn off dialog says it is going to remove them; only what is on screen counts.
  expect(html.split("<dialog")[0]).not.toContain("Kedua izin macOS dihapus");
});

test("Set it up has no empty card under it", () => {
  const html = screen({ hint: "no-service" });
  expect(html).toContain("Siapkan");
  expect(html).not.toMatch(/data-slot="card-content"[^>]*><\/div>/);
});

test("the page's status read is let in by the dashboard", async () => {
  desktopApiDeps.broker = { status: async () => off } as unknown as DesktopBroker;
  console.warn = () => {};
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input === "/api/session") return Response.json({ token: TOKEN, readOnly: false });
    const req = new Request(`http://127.0.0.1:5993${input}`, init);
    return desktopModule.read!(null as never, new URL(req.url), req, { readOnly: false, token: TOKEN });
  }) as typeof fetch;

  const store = createDesktopStore();
  await store.refresh();

  expect(store.get().stale).toBe(false);
  expect(store.get().status?.state).toBe("off");
});

/** The route with `token` as the page token of a restarted dashboard; `/api/session` hands out `given`. */
async function readAfterRestart(given: string) {
  const reads: { url: string; status: number }[] = [];
  console.warn = () => {};
  desktopApiDeps.broker = { status: async () => off } as unknown as DesktopBroker;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input === "/api/session") return Response.json({ token: given, readOnly: false });
    const req = new Request(`http://127.0.0.1:5993${input}`, init);
    const res = await desktopModule.read!(null as never, new URL(req.url), req, { readOnly: false, token: "new-token" });
    reads.push({ url: input, status: res!.status });
    return res;
  }) as typeof fetch;
  await loadSession();
  const store = createDesktopStore();
  return { reads, store };
}

test("a 403 after a restart is asked once more with the new token", async () => {
  const { reads, store } = await readAfterRestart("old-token");
  const serve = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    input === "/api/session" ? Response.json({ token: "new-token", readOnly: false }) : serve(input, init)) as typeof fetch;
  await store.refresh();

  expect(reads).toEqual([{ url: "/api/desktop", status: 403 }, { url: "/api/desktop", status: 200 }]);
  expect(store.get().stale).toBe(false);
  expect(store.get().status?.state).toBe("off");
});

test("403 twice shows the note and asks no third time", async () => {
  const { reads, store } = await readAfterRestart("old-token");
  await store.refresh();

  expect(reads.map((r) => r.status)).toEqual([403, 403]);
  expect(store.get().stale).toBe(true);
});

/** A page whose token is out of date; `post` answers each Stop that carries the new one. */
async function stopPage(post: () => Promise<Response>, session: () => Promise<Response>) {
  const sent: { url: string; token: string | undefined }[] = [];
  let token = "old-token";
  console.warn = () => {};
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input === "/api/session") return token === "old-token" ? Response.json({ token, readOnly: false }) : session();
    if (init?.method !== "POST") return Response.json(off);
    const given = (init.headers as Record<string, string>)["X-CM-Token"];
    sent.push({ url: input, token: given });
    if (given === "new-token") return post();
    token = "new-token";
    return Response.json({ error: "invalid token" }, { status: 403 });
  }) as typeof fetch;
  resetSession();
  await loadSession();
  return sent;
}
const newSession = async () => Response.json({ token: "new-token", readOnly: false });

test("Stop goes at once, without waiting for reads, and once more with a new token", async () => {
  const sent = await stopPage(async () => Response.json({ ...off, state: "stopped" }), newSession);
  const release = awaitRead();
  try {
    const store = createDesktopStore();
    const before = Date.now();
    await store.run("stop");
    expect(Date.now() - before).toBeLessThan(1_000);
    expect(sent).toEqual([{ url: "/api/desktop/stop", token: "old-token" }, { url: "/api/desktop/stop", token: "new-token" }]);
    expect(store.get().status?.state).toBe("stopped");
    expect(store.get().note).toBeNull();
  } finally {
    release();
  }
});

test("the time limit covers reading the token again, and nothing is sent after it", async () => {
  let give!: (r: Response) => void;
  const sent = await stopPage(async () => Response.json({ ...off, state: "stopped" }), () => new Promise((r) => (give = r)));
  const store = createDesktopStore(undefined, undefined, 30);
  await store.refresh();
  await store.run("stop");
  expect(store.get().note).toBe("stop-failed");
  give(await newSession());
  await Bun.sleep(10);
  expect(store.get().status?.state).not.toBe("stopped");
  expect(store.get().pending.size).toBe(0);
});

test("the last picture is let in as the page's <img> asks for it, without a token in the address", async () => {
  desktopApiDeps.broker = { seen: () => ({ image: "AAAA" }) } as unknown as DesktopBroker;
  const html = screen({ state: "ready", grants: { ax: true, screen: true }, seen: { at: 7, app: "Mail" } });
  const src = /<img src="([^"]+)"/.exec(html)![1]!;
  expect(src).toBe("/api/desktop/seen?at=7");
  expect(html).not.toMatch(/crossorigin|referrerpolicy/i);

  // What a browser sends for a same-origin <img>: the fetch-site header and no token.
  const req = new Request(`http://127.0.0.1:5993${src}`, { headers: { "sec-fetch-site": "same-origin" } });
  const res = await desktopModule.read!(null as never, new URL(req.url), req, { readOnly: false, token: TOKEN });

  expect(res!.status).toBe(200);
  expect(res!.headers.get("content-type")).toBe("image/jpeg");
});

const asking = (detail?: AskDetail) => ({
  state: "asking" as const,
  grants: { ax: true, screen: true },
  ask: { id: "q", key: "k", agent: { id: "a", name: "Theo" }, verb: "type" as const, risk: "send" as const, name: "Body", app: "Mail", crop: "AAAA", at: 0, until: 1, detail },
});

test("the question says what will be typed, pressed or where a drag ends", () => {
  const long = "x".repeat(500);
  const cases: [AskDetail, string, string][] = [
    [{ kind: "text", text: "hello↵" }, "Text: “hello↵”", "Teks: “hello↵”"],
    [{ kind: "text", text: long }, `Text: “${long}”`, `Teks: “${long}”`],
    [{ kind: "keys", text: "cmd+return" }, "How: cmd+return", "Cara: cmd+return"],
    [{ kind: "to", text: "Trash" }, "To: Trash", "Ke: Trash"],
  ];
  for (const [detail, en, id] of cases) {
    setCurrentLang("en");
    expect(SAY().detailLine(detail)).toBe(en);
    expect([detailLine(detail, "en"), detailLine(detail, "id")]).toEqual([en, id]);
    const html = screen(asking(detail));
    // Under the agent's name, above the picture, breaking inside long words.
    expect(html).toMatch(/>Theo<\/p><p class="whitespace-pre-wrap break-words text-sm leading-5">[^<]*<\/p><\/div><button[^>]*><img/);
    expect(html).toContain(id);
  }
});

test("a question without a detail has no line for it", () => {
  expect(screen(asking())).toMatch(/>Theo<\/p><\/div><button[^>]*><img/);
});

/** The page as drawn in `lang`, without the closed Turn off dialog. */
const shown = (lang: "en" | "id", status: Partial<DesktopStatus>) => {
  screen({});
  setCurrentLang(lang);
  const view = { status: { ...off, canAnswer: false, canWatch: false, ...status }, stale: false, old: false, pending: new Set(), opened: null, note: null, setupError: null } as never;
  return renderToStaticMarkup(<DesktopScreen view={view} run={() => {}} now={0} />).split("<dialog")[0]!;
};
const LANGS = [
  { lang: "en", question: "Type into &quot;Body&quot; in Mail?", waiting: "An agent is waiting for your answer.", now: "Now:", empty: "The window an agent works in shows here." },
  { lang: "id", question: "Ketik di &quot;Body&quot; di Mail?", waiting: "Agent menunggu jawaban Anda.", now: "Sekarang:", empty: "Jendela yang sedang dikerjakan agent tampil di sini." },
] as const;

for (const { lang, question, waiting, now, empty } of LANGS) {
  test(`asking in ${lang}: the question leads the card and is said once on screen`, () => {
    const html = shown(lang, asking());
    expect(html).toContain(`role="group" aria-label="${question}"`);
    expect(html).toMatch(/<p class="break-words text-base font-medium leading-6">[^<]*<\/p><p[^>]*>Theo<\/p>/);
    // Once as the card's first line, once as its name for a screen reader.
    expect(html.split(question).length - 1).toBe(2);
    expect(html).toContain(waiting);
  });

  test(`asking in ${lang}: the last action is not called current`, () => {
    const held = { user: { id: "a", name: "Theo" }, action: { verb: "see" as const, name: "", app: "Mail" } };
    expect(shown(lang, { ...asking(), ...held })).not.toContain(now);
    expect(shown(lang, { ...asking(), ...held, state: "working", ask: null })).toContain(now);
  });

  test(`no picture yet in ${lang}: a low box that says what comes there`, () => {
    const html = shown(lang, { state: "ready", grants: { ax: true, screen: true } });
    expect(html).toContain(empty);
    expect(html).toContain("bg-muted h-40");
  });
}

test("a question scrolls nothing and cuts nothing: every text wraps", () => {
  const name = "n".repeat(300);
  const text = "x".repeat(500);
  const html = shown("en", { ...asking({ kind: "text", text }), ask: { ...asking({ kind: "text", text }).ask, name, agent: { id: "a", name } } });
  // The words only: the picture's button clips its own corners.
  const card = html.slice(html.indexOf('role="group"'), html.indexOf("<figure")).replace(/<button type="button" aria-label="Enlarge .*?<\/button>/, "");
  expect(card).not.toMatch(/max-h-(18|30)|overflow-|truncate|line-clamp/);
  expect(card).toContain(`Text: “${text}”`);
  expect(card.match(/break-words/g)).toHaveLength(3);
});

test("the asking agent's name is said once: not in the card when it already stands above", () => {
  const holder = shown("en", { ...asking(), user: { id: "a", name: "Theo" } });
  expect(holder.split(">Theo<").length - 1).toBe(1);
  expect(holder).toMatch(/Type into &quot;Body&quot; in Mail\?<\/p><\/div><button[^>]*><img/);
  const other = shown("en", { ...asking(), user: { id: "b", name: "Ana" } });
  expect(other).toMatch(/>Theo<\/p><\/div><button[^>]*><img/);
});

const lineBar = { en: "To stop the agent, press Esc on the Mac.", id: "Untuk menghentikan agent, tekan Esc di Mac." };
const drawn = (status: Partial<DesktopStatus>, over: { lineLost?: boolean; stale?: boolean; now?: number; privacy?: boolean } = {}) => {
  const view = { status: { ...off, grants: { ax: true, screen: true }, canAnswer: false, canWatch: false, ...status }, stale: !!over.stale, old: false, pending: new Set(), opened: null, note: null, setupError: null } as never;
  return renderToStaticMarkup(<DesktopScreen view={view} run={() => {}} now={over.now ?? 0} lineLost={over.lineLost} privacy={over.privacy} />).split("<dialog")[0]!;
};

/** The picture box on another device, fed over a fake socket: the real feed, decoder and canvas. */
async function livePage() {
  const restore = installTinyDom();
  const g = globalThis as unknown as { WebSocket: unknown; createImageBitmap: unknown };
  const before = { WebSocket: g.WebSocket, createImageBitmap: g.createImageBitmap };
  const proto = Object.getPrototypeOf(tinyBox()) as { getContext?: unknown };
  let socket: SocketLike, decodes = 0, seq = 0;
  const wordsAtDraw: string[] = [];
  g.WebSocket = class {
    readyState = 1;
    constructor() { socket = this as unknown as SocketLike; }
    send() {}
    close() {}
  };
  g.createImageBitmap = async () => (decodes++, { width: 10, height: 5, close() {} });
  globalThis.fetch = (async () => Response.json({ token: TOKEN, readOnly: false })) as unknown as typeof fetch;
  forgetDecoders([]);
  await BrowserCanvas.preload();
  const box = tinyBox();
  const caption = (n: Node): Node | undefined => (n.nodeName === "FIGCAPTION" ? n : [...n.childNodes].map(caption).find(Boolean));
  const words = () => caption(box)!.textContent;
  proto.getContext = () => ({ drawImage: () => wordsAtDraw.push(words()!) });
  const root = createRoot(box);
  const push = async (frame: object) => {
    socket.onmessage!({ data: JSON.stringify(frame) });
    await Bun.sleep(20);
  };
  let ready = false;
  return {
    words, wordsAtDraw,
    text: () => box.textContent,
    decodes: () => decodes,
    async status(status: Partial<DesktopStatus>) {
      const all = { ...off, canAnswer: false, canWatch: true, ...status } as DesktopStatus;
      flushSync(() => root.render(<DesktopPicture status={all} now={0} />));
      await Bun.sleep(20);
      if (!ready) await push({ type: "ready" });
      ready = true;
    },
    picture: (app: string | null | undefined) => push({ type: "bframe", id: DESKTOP_ID, seq: ++seq, data: "AAAA", w: 10, h: 5, app }),
    async leave() {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's own scheduler still looks at `window` once
      delete proto.getContext;
      Object.assign(g, before);
      restore();
    },
  };
}

for (const lang of ["en", "id"] as const) {
  test(`line lost in ${lang}: the Esc bar only while an agent holds the Mac, and never with the old-data bar`, () => {
    setCurrentLang(lang);
    for (const state of ["working", "paused", "asking", "locked"] as const) {
      const html = drawn({ state }, { lineLost: true, stale: true });
      expect(html).toContain(lineBar[lang]);
      expect(html).not.toContain(SAY().stale);
    }
    for (const state of ["ready", "stopped"] as const) expect(drawn({ state }, { lineLost: true })).not.toContain(lineBar[lang]);
    expect(drawn({ state: "working" })).not.toContain(lineBar[lang]);
  });

  test(`one switch left in ${lang}: it is named`, () => {
    setCurrentLang(lang);
    const html = drawn({ state: "needs-grant", grants: { ax: true, screen: false } });
    expect(html).toContain(lang === "en" ? "Turn on one more switch in macOS: Screen Recording." : "Tinggal satu sakelar lagi di macOS: Perekaman Layar.");
    expect(drawn({ state: "needs-grant", grants: { ax: false, screen: true } })).toContain(SAY().oneSwitch(SAY().permission.ax));
    expect(drawn({ state: "needs-grant", grants: { ax: false, screen: false } })).toContain(SAY().needsGrant);
  });

  test(`a permission lost while the agent holds the Mac in ${lang}: said once, and nothing is called current`, () => {
    setCurrentLang(lang);
    for (const state of ["working", "paused"] as const) {
      const html = drawn({ state, lost: "screen", grants: { ax: true, screen: false }, user: { id: "a", name: "coder" }, action: { verb: "click", name: "Send", app: "Mail" } });
      expect(html.split(SAY().lost(SAY().permission.screen)).length - 1).toBe(1);
      expect(html).not.toContain(SAY().working("coder"));
      expect(html).not.toContain(SAY().action);
    }
  });

  test(`what was not done in ${lang}: the minutes left after his No, then the plain sentence`, () => {
    setCurrentLang(lang);
    const at = (again: number | null, now: number) => drawn({ state: "ready", notDone: { name: "Send", again } }, { now });
    expect(at(600_000, 0)).toContain(SAY().saidNo("Send", 10));
    expect(at(600_000, 539_000)).toContain(SAY().saidNo("Send", 2));
    expect(at(600_000, 599_999)).toContain(SAY().saidNo("Send", 1));
    for (const html of [at(600_000, 600_000), at(null, 0)]) expect(html).toContain(SAY().notDone("Send"));
  });

  test(`stopped in ${lang}: Allow again is in the card under its line, not in the header`, () => {
    setCurrentLang(lang);
    const html = drawn({ state: "stopped" });
    const [header, card] = html.split('data-slot="card"') as [string, string];
    expect(header).toContain(`>${SAY().turnOff}</button>`);
    expect(header).not.toContain(SAY().allowAgain + "</button>");
    expect(card).toContain("flex flex-wrap items-center gap-x-3 gap-y-2");
    expect(card).toMatch(new RegExp(`${SAY().allowAgain}</button><p class="min-w-0 flex-1 basis-56 text-sm">${SAY().allowNext}</p>`));
  });

  test(`off in ${lang}: Turn on stands before its sentence in the card, the header has no button`, () => {
    setCurrentLang(lang);
    const [header, card] = drawn({ state: "off" }).split('data-slot="card"') as [string, string];
    expect(header).not.toContain("<button");
    expect(card).toMatch(new RegExp(`${SAY().turnOn}</button><p class="min-w-0 flex-1 basis-56 text-sm">${SAY().offNext}</p>`));
  });

  test(`the holder in ${lang}: since when stands after a long name that is cut`, () => {
    setCurrentLang(lang);
    const name = "n".repeat(200);
    const since = new Date(2026, 0, 1, 13, 39).getTime();
    const html = drawn({ state: "working", user: { id: "a", name }, since });
    const time = `${lang === "en" ? "since" : "sejak"} ${fmtClock(new Date(since))}`;
    expect(html).toContain(`<span class="min-w-0 truncate font-medium" title="${name}">${name}</span><span class="shrink-0 text-sm font-normal text-muted-foreground">${time}</span>`);
    expect(html).toContain(`${SAY().stop}</button>`);
  });

  test(`a name equal to the app's in ${lang}: the question and the Now line say the app once`, () => {
    setCurrentLang(lang);
    const line = lang === "en" ? "Type in Terminal" : "Ketik di Terminal";
    const card = shown(lang, { ...asking(), ask: { ...asking().ask, name: "Terminal", app: "Terminal" } });
    expect(card).toContain(`aria-label="${line}?"`);
    setCurrentLang(lang);
    const now = drawn({ state: "working", action: { verb: "type", name: " terminal ", app: "Terminal" }, user: { id: "a", name: "Theo" } });
    expect(now).toContain(`${SAY().action} ${line}<`);
  });

  test(`live picture in ${lang}: its words are those of the picture drawn, whatever the status says`, async () => {
    setCurrentLang(lang);
    const said = lang === "en"
      ? { display: "The Mac's screen, live", safari: "The window agents work in: Safari, live", first: "The first picture is on its way." }
      : { display: "Layar Mac, langsung", safari: "Jendela yang sedang dikerjakan agent: Safari, langsung", first: "Gambar pertama segera muncul." };
    const page = await livePage();
    try {
      const behind = { state: "working", behind: "Safari", away: null } as const;
      await page.status({ ...behind, state: "paused", away: "Safari" });
      expect(page.text()).toContain(SAY().here); // put away: no picture comes until it is back
      expect(page.text()).not.toContain(said.first);
      await page.status(behind);
      expect(page.words()).toBe("");
      expect(page.text()).toContain(said.first);
      await page.picture(null);
      expect(page.words()).toBe(said.display); // the window's first picture is not there yet
      await page.picture("Safari");
      expect(page.words()).toBe(said.safari);
      await page.status({ state: "ready", behind: null });
      expect(page.words()).toBe(said.safari);
      await page.picture(null);
      expect(page.words()).toBe(said.display);
      await page.picture(undefined); // a server that does not say
      expect(page.words()).toBe("");
      // Never before the picture: what stood below while each one was being drawn. And one decode for each.
      expect(page.wordsAtDraw).toEqual(["", said.display, said.safari, said.display]);
      expect(page.decodes()).toBe(4);
    } finally {
      await page.leave();
    }
  });
}

test("the live picture: watching again starts with the words of the picture kept, and nothing listens once the page is left", async () => {
  const page = await livePage();
  const { sinks } = decoderFor(DESKTOP_ID) as unknown as { sinks: Set<unknown> };
  const listening = () => sinks.size;
  try {
    await page.status({ state: "working", behind: "Safari" });
    await page.picture("Safari");
    await page.status({ state: "ready", canWatch: false });
    expect([page.words(), listening()]).toEqual(["", 0]);
    await page.status({ state: "ready" });
    expect([page.words(), listening()]).toEqual([SAY().window("Safari", SAY().now), 2]); // the canvas and the words
  } finally {
    await page.leave();
  }
  expect(listening()).toBe(0);
});

test("working behind his windows says so, in both languages; only the working state does", () => {
  const user = { id: "a", name: "Amel" };
  const said = { en: "Amel is working in Safari, behind your windows. You can keep using the Mac.", id: "Amel sedang bekerja di Safari, di belakang jendela Anda. Mac tetap bisa Anda pakai." };
  for (const lang of ["en", "id"] as const) {
    setCurrentLang(lang);
    expect(drawn({ state: "working", user, behind: "Safari" })).toContain(said[lang]);
    for (const behind of [null, ""]) expect(drawn({ state: "working", user, behind })).toContain(SAY().working("Amel"));
    const paused = drawn({ state: "paused", user, behind: "Safari" });
    expect(paused).toContain(SAY().paused);
    expect(paused).not.toContain(said[lang]);
  }
});

test("the picture box says which window it shows, or why it is empty, in both languages", () => {
  const user = { id: "a", name: "Amel" };
  const said = {
    en: { first: "The first picture is on its way.", front: "An agent works in the window in front on this Mac.", here: "The window an agent works in shows here.", ago: "The window agents work in: Safari, 1 s ago", last: "What the agent last saw in Mail, 1 s ago", lastSafari: "What the agent last saw in Safari, 1 s ago" },
    id: { first: "Gambar pertama segera muncul.", front: "Agent bekerja di jendela paling depan di Mac ini.", here: "Jendela yang sedang dikerjakan agent tampil di sini.", ago: "Jendela yang sedang dikerjakan agent: Safari, 1 detik lalu", last: "Yang terakhir dilihat agent di Mail, 1 detik lalu", lastSafari: "Yang terakhir dilihat agent di Safari, 1 detik lalu" },
  };
  const large = "aspect-[16/10]", low = "bg-muted h-40";
  for (const lang of ["en", "id"] as const) {
    setCurrentLang(lang);
    const t = said[lang], behind = { state: "working", user, behind: "Safari" } as const;
    const cases: [Partial<DesktopStatus>, string, string][] = [
      [behind, t.first, large],
      [{ ...behind, seen: { app: "Safari", at: 1_000 } }, `${t.ago}</figcaption>`, large],
      [{ ...behind, seen: { app: "Mail", at: 1_000 } }, `${t.last}</figcaption>`, large],
      [{ ...behind, canWatch: true }, "></figcaption>", large], // no picture drawn yet, so no words
      [{ state: "working", user }, t.front, low],
      [{ state: "ready" }, t.here, low],
      [{ state: "ready", canWatch: true }, "></figcaption>", low], // from another device: nothing comes until an agent works
      [{ ...behind, state: "locked" }, t.here, low],
      [{ ...behind, state: "paused", away: "Safari" }, t.here, low], // no picture comes until the window is back
      [{ ...behind, state: "paused", away: "Safari", canWatch: true }, "></figcaption>", large], // its empty text: the live page test
      [{ ...behind, state: "paused", away: "Safari", seen: { app: "Safari", at: 1_000 } }, `${t.lastSafari}</figcaption>`, large],
      [{ ...behind, state: "paused" }, t.first, large], // by the owner's hand
    ];
    for (const [status, text, box] of cases) {
      const html = drawn(status, { now: 2_000 });
      expect(html).toContain(text);
      expect(html).toContain(box);
    }
    // A long name is cut in the line and whole in its tooltip.
    const app = "n".repeat(300);
    expect(drawn({ ...behind, behind: app, seen: { app, at: 1_000 } }, { now: 2_000 })).toMatch(new RegExp(`<figcaption class="h-4 truncate [^>]*title="[^"]*${app}`));
  }
});

test("privacy mode: the box on this Mac is low and says so, with no picture; not known yet and off draw as before", () => {
  const behind = { state: "working", user: { id: "a", name: "Amel" }, behind: "Safari" } as const;
  const seen = { app: "Safari", at: 1_000 };
  for (const [lang, text] of [["en", "Hidden in privacy mode"], ["id", "Disembunyikan dalam mode privasi"]] as const) {
    setCurrentLang(lang);
    for (const status of [behind, { ...behind, seen }, { state: "ready", seen }, { state: "ready" }] as const) {
      const html = drawn(status, { privacy: true });
      expect(html).toContain(`>${text}</p>`);
      expect(html).toContain("bg-muted h-40");
      expect(html).not.toContain("<img");
      expect(html).toMatch(/<figcaption[^>]*><\/figcaption>/);
      for (const privacy of [undefined, false]) expect(drawn(status, { privacy })).not.toContain(text);
    }
    expect(drawn({ ...behind, seen }, { privacy: undefined })).toContain("<img");
    const live = drawn({ ...behind, canWatch: true }, { privacy: true });
    expect(live).not.toContain(text);
    expect(live).toContain("aspect-[16/10]");
  }
});

test("the page's icon is the mouse pointer, not the theme button's monitor", () => {
  const html = drawn({ state: "ready" });
  expect(html).toContain("lucide-mouse-pointer-click");
  expect(html).not.toContain("lucide-monitor");
});

test("the hint beside No takes the free width, and the picture of the place sits beside the words when wide", () => {
  const html = shown("en", asking());
  expect(html).toContain('<p class="min-w-0 grow basis-48 text-sm">To agree, click Yes on the card that appeared on this Mac.</p>');
  expect(html).toContain('class="flex flex-col gap-2 sm:flex-row sm:items-start"');
  expect(shown("en", { ...asking(), ask: { ...asking().ask, crop: undefined } })).not.toContain("<img");
});

test("the page calls itself Hands-free, never Desktop, in both languages", () => {
  for (const lang of ["en", "id"] as const) {
    setCurrentLang(lang);
    expect(SAY().title).toBe(DESKTOP_NAME);
    expect(JSON.stringify(SAY())).not.toContain("Desktop");
  }
});

test("off with a hint has no card; off without one and unsupported keep theirs", () => {
  for (const hint of ["reset-failed", "no-service"] as const) expect(screen({ hint })).not.toContain('data-slot="card"');
  expect(screen({})).toContain("Setelah itu, nyalakan dua sakelar di macOS.");
  expect(screen({ state: "unsupported" })).toContain("macOS 14");
});

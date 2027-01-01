import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { DesktopStatus, State } from "../src/desktop/desktop.types.ts";
import { setCurrentLang, type Lang } from "../src/lang/lang.ts";
import { preloadAt, renderPage } from "../src/web/app.routes.tsx";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { createDesktopStore, pollMs, STOP_WAIT_MS, type DesktopView } from "../src/web/lib/desktop.ts";
import { fmtClock } from "../src/web/lib/format.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { DesktopScreen } from "../src/web/pages/desktop.page.tsx";
import { installTinyDom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

const NOW = 1_000_000;
const LONG = "A very long agent name that goes on and on for sixty chars!!";
const ask = { id: "q1", key: "k", agent: { id: "a", name: "Theo" }, verb: "click" as const, risk: "send" as const, name: "Send", app: "Mail", crop: "AAAA", at: NOW, until: NOW + 1 };
const status = (over: Partial<DesktopStatus> = {}): DesktopStatus => ({
  state: "ready", grants: { ax: true, screen: true }, lost: null, hint: null, user: null, since: null, queue: [], action: null, ask: null, notDone: null, canAnswer: false, canWatch: false, seen: null, halted: null, behind: null, away: null, ...over,
});
const held = { user: { id: "a", name: LONG }, action: { verb: "click" as const, name: "Send", app: "Mail" } };
const view = (s: DesktopStatus | null, over: Partial<DesktopView> = {}): DesktopView => ({ status: s, stale: false, old: false, pending: new Set(), opened: null, note: null, setupError: null, ...over });
const draw = (v: DesktopView) => renderToStaticMarkup(<DesktopScreen view={v} run={() => {}} now={NOW} />);
/** The visible names of the buttons, the closed confirm dialog and the pictures that open the viewer aside. */
const buttons = (html: string) => [...html.split("<dialog")[0]!.matchAll(/<button(?![^>]*aria-label="(?:Enlarge|Perbesar) )[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]*>/g, ""));
const INSIDE_WORDS = /helper|broker|socket|TCC/i;

// The viewer's code is downloaded by itself (chat.lightbox.tsx): these expect it on screen at once.
beforeAll(() => Lightbox.preload());
afterAll(() => setCurrentLang("en"));

const STATES: [State, Partial<DesktopStatus>, Record<Lang, [string, string[]]>][] = [
  ["unsupported", {}, { en: ["Not available on this computer yet.", []], id: ["Belum tersedia di komputer ini.", []] }],
  ["off", {}, { en: ["Agents can use the mouse and keyboard", ["Turn on"]], id: ["Agent bisa memakai mouse dan keyboard", ["Nyalakan"]] }],
  ["needs-grant", { grants: { ax: false, screen: false } }, { en: ["Turn on two switches", ["Turn off", "Open settings", "Open settings"]], id: ["Nyalakan dua sakelar", ["Matikan", "Buka pengaturan", "Buka pengaturan"]] }],
  ["ready", {}, { en: ["Ready. No agent is using the mouse and keyboard.", ["Turn off"]], id: ["Siap. Belum ada agent yang memakai mouse dan keyboard.", ["Matikan"]] }],
  ["working", held, { en: ["is using the Mac.", ["Stop"]], id: ["sedang memakai Mac.", ["Hentikan"]] }],
  ["paused", held, { en: ["You have the mouse. The agent is waiting.", ["Stop"]], id: ["Mouse sedang Anda pakai.", ["Hentikan"]] }],
  ["paused", { ...held, behind: "TextEdit", away: "TextEdit" }, {
    en: ["The TextEdit window is minimised, hidden or on another desktop. The agent is waiting for it.", ["Stop"]],
    id: ["Jendela TextEdit sedang diciutkan, disembunyikan, atau ada di layar lain. Agent menunggunya.", ["Hentikan"]],
  }],
  ["asking", { ...held, ask }, { en: ["An agent is waiting for your answer.", ["Stop", "No"]], id: ["Agent menunggu jawaban Anda.", ["Hentikan", "Tidak"]] }],
  ["stopped", {}, { en: ["Stopped. No agent can use the Mac.", ["Turn off", "Allow again"]], id: ["Dihentikan.", ["Matikan", "Izinkan lagi"]] }],
  ["locked", {}, { en: ["waits until you unlock it", ["Stop"]], id: ["sampai Anda membukanya", ["Hentikan"]] }],
];

describe("each state, both languages", () => {
  for (const [state, over, expected] of STATES) {
    for (const lang of ["en", "id"] as const) {
      test(`${state} in ${lang}`, () => {
        setCurrentLang(lang);
        const html = draw(view(status({ state, ...over })));
        expect(html).toContain(expected[lang][0]);
        expect(buttons(html)).toEqual(expected[lang][1]);
        expect(html).not.toMatch(INSIDE_WORDS);
      });
    }
  }
});

describe("hints", () => {
  for (const lang of ["en", "id"] as const) {
    test(`no-service, reset-failed, old-row and dead in ${lang}`, () => {
      setCurrentLang(lang);
      const noService = draw(view(status({ state: "off", hint: "no-service" })));
      expect(noService).toContain(lang === "en" ? "Agents can use the mouse and keyboard of this Mac once claude-manager starts by itself on it." : "Agent bisa memakai mouse dan keyboard Mac ini setelah claude-manager berjalan otomatis di sini.");
      expect(noService).not.toContain("Terminal");
      expect(buttons(noService)).toEqual([lang === "en" ? "Set it up" : "Siapkan"]);
      expect(buttons(draw(view(status({ state: "off", hint: "reset-failed" }))))).toEqual([lang === "en" ? "Try again" : "Coba lagi"]);
      const oldRow = draw(view(status({ state: "needs-grant", hint: "old-row", grants: { ax: false, screen: true } })));
      expect(oldRow).toContain(lang === "en" ? "with this icon" : "berikon ini");
      expect(oldRow).toContain("/favicon.svg");
      expect(oldRow).toContain(lang === "en" ? "&quot;claude-manager&quot; with this icon." : "&quot;claude-manager&quot; dengan ikon ini.");
      const dead = draw(view(status({ state: "needs-grant", hint: "dead", grants: { ax: true, screen: false } })));
      expect(dead).toContain(lang === "en" ? "did not accept the switch for Screen Recording" : "belum menerima sakelar Perekaman Layar");
      expect(buttons(dead)).toContain(lang === "en" ? "Put it right" : "Bereskan");
      for (const html of [noService, oldRow, dead]) expect(html).not.toMatch(INSIDE_WORDS);
    });
  }
  test("an unsupported computer is told it is about the mouse and keyboard, in both languages", () => {
    for (const [lang, next] of [
      ["en", "Agents can use the mouse and keyboard of a Mac with macOS 14 or newer."],
      ["id", "Agent bisa memakai mouse dan keyboard di Mac dengan macOS 14 atau lebih baru."],
    ] as const) {
      setCurrentLang(lang);
      expect(draw(view(status({ state: "unsupported" })))).toContain(next);
    }
  });
  test("a permission lost while ready shows only that row", () => {
    setCurrentLang("en");
    const html = draw(view(status({ lost: "screen", grants: { ax: true, screen: false } })));
    expect(html).toContain("macOS turned off Screen Recording.");
    expect(html).not.toContain("Accessibility");
    expect(buttons(html)).toEqual(["Turn off", "Open settings"]);
    expect(html).toContain('aria-label="Open settings for Screen Recording"');
    expect(html).not.toContain("<figure");
  });
  test("the picture stays only for a live view that lost Accessibility alone", () => {
    const noClick = { lost: "ax" as const, grants: { ax: false, screen: true } };
    expect(draw(view(status(noClick)))).not.toContain("<figure");
    expect(draw(view(status({ ...noClick, canWatch: true })))).toContain("<figure");
    expect(draw(view(status({ lost: "screen", grants: { ax: true, screen: false }, canWatch: true })))).not.toContain("<figure");
  });
  test("the age of the last picture is said in full", () => {
    const seen = (ms: number) => status({ seen: { at: NOW - ms, app: "Mail" } });
    setCurrentLang("id");
    expect(draw(view(seen(12_000)))).toContain("di Mail, 12 detik lalu");
    expect(draw(view(seen(180_000)))).toContain("di Mail, 3 menit lalu");
    setCurrentLang("en");
    expect(draw(view(seen(180_000)))).toContain("in Mail, 3 min ago");
  });
});

describe("questions", () => {
  test("no Yes on this Mac; both answers elsewhere; gone once answered", () => {
    setCurrentLang("en");
    const here = draw(view(status({ state: "asking", ask })));
    expect(buttons(here)).toEqual(["Stop", "No"]);
    expect(here).toContain("To agree, click Yes on the card that appeared on this Mac.");
    expect(here).toContain("data:image/jpeg;base64,AAAA");
    expect(buttons(draw(view(status({ state: "asking", ask, canAnswer: true }))))).toEqual(["Stop", "Yes, this once", "No"]);
    expect(draw(view(status({ state: "working", ...held })))).not.toContain("card that appeared on this Mac");
  });
});

describe("rough data and picture", () => {
  test("long names are cut and a queue of five shows two names and +3", () => {
    setCurrentLang("en");
    const queue = ["One", "Two", "Three", "Four", "Five"].map((name) => ({ id: name, name }));
    const html = draw(view(status({ state: "working", ...held, queue, seen: { at: NOW - 12_000, app: "W".repeat(80) } })));
    expect(html).toContain("One, Two +3");
    expect(html).not.toContain("Three");
    expect(html).toContain(`title="${LONG}"`);
    expect(html).toContain("truncate");
  });
  test("the current action is said in his language", () => {
    const now = (verb: "click" | "type" | "scroll" | "see", name: string) => draw(view(status({ state: "working", ...held, action: { verb, name, app: "TextEdit" } })));
    const cases = [
      ["click", "Save", "Click &quot;Save&quot; in TextEdit", "Klik &quot;Save&quot; di TextEdit"],
      ["see", "", "Looking at TextEdit", "Melihat TextEdit"],
      ["click", "", "Click in TextEdit", "Klik di TextEdit"],
      ["type", "", "Type in TextEdit", "Ketik di TextEdit"],
      ["scroll", "Send", "Scroll in TextEdit", "Gulir di TextEdit"],
    ] as const;
    for (const [verb, name, en, id] of cases) {
      setCurrentLang("en");
      expect(now(verb, name)).toContain(`Now: ${en}<`);
      setCurrentLang("id");
      expect(now(verb, name)).toContain(`Sekarang: ${id}<`);
    }
    setCurrentLang("en");
    expect(now("click", "x".repeat(200))).toContain("line-clamp-2 break-words");
  });
  test("the place in the list stands before the action, and only for a list", () => {
    type Action = NonNullable<DesktopStatus["action"]>;
    const now = (action: Omit<Action, "app">, app = "Safari") => draw(view(status({ state: "working", ...held, action: { ...action, app } })));
    const cases: [Omit<Action, "app">, string, string][] = [
      [{ verb: "click", name: "Simpan", step: { n: 3, of: 8 } }, "Step 3 of 8 · Click &quot;Simpan&quot; in Safari", "Langkah 3 dari 8 · Klik &quot;Simpan&quot; di Safari"],
      [{ verb: "click", name: "Simpan" }, "Click &quot;Simpan&quot; in Safari", "Klik &quot;Simpan&quot; di Safari"],
      [{ verb: "fill", name: "" }, "Type in Safari", "Ketik di Safari"],
      [{ verb: "fill", name: "Nama" }, "Fill in &quot;Nama&quot; in Safari", "Isi &quot;Nama&quot; di Safari"],
      [{ verb: "hover", name: "Menu" }, "Point at &quot;Menu&quot; in Safari", "Arahkan ke &quot;Menu&quot; di Safari"],
      [{ verb: "hover", name: "" }, "Point in Safari", "Arahkan di Safari"],
      [{ verb: "draw", name: "Kanvas" }, "Draw in &quot;Kanvas&quot; in Safari", "Gambar di &quot;Kanvas&quot; di Safari"],
      [{ verb: "draw", name: "" }, "Draw in Safari", "Gambar di Safari"],
      [{ verb: "window", name: "" }, "Arrange a window in Safari", "Atur jendela di Safari"],
      [{ verb: "app", name: "Safari" }, "Opening Safari", "Membuka Safari"],
      [{ verb: "wait", name: "Saved", step: { n: 8, of: 8 } }, "Step 8 of 8 · Waiting for &quot;Saved&quot; in Safari", "Langkah 8 dari 8 · Menunggu &quot;Saved&quot; di Safari"],
      [{ verb: "wait", name: "" }, "Waiting in Safari", "Menunggu di Safari"],
      [{ verb: "see", name: "", step: { n: 1, of: 2 } }, "Step 1 of 2 · Looking at Safari", "Langkah 1 dari 2 · Melihat Safari"],
    ];
    for (const [action, en, id] of cases) {
      setCurrentLang("en");
      expect(now(action)).toContain(`Now: ${en}<`);
      setCurrentLang("id");
      expect(now(action)).toContain(`Sekarang: ${id}<`);
    }
    setCurrentLang("en");
    expect(now({ verb: "click", name: "x".repeat(200), step: { n: 3, of: 8 } })).toMatch(/line-clamp-2 break-words[^>]*>Now: Step 3 of 8 · Click &quot;x{200}/);
  });
  test("the box is low until there is a picture, then a screen's shape", () => {
    const box = "aspect-[16/10] max-h-[70vh]";
    const before = draw(view(status()));
    expect(before).toContain("bg-muted h-40");
    expect(before).not.toContain(box);
    const after = draw(view(status({ seen: { at: NOW - 12_000, app: "Mail" } })));
    expect(after).toContain(box);
    expect(after).not.toContain("h-40");
    expect(after).toContain(`/api/desktop/seen?at=${NOW - 12_000}`);
    expect(after).toContain("What the agent last saw in Mail, 12 s ago");
  });
  test("a viewer that may watch gets the live canvas instead of the still", () => {
    const html = draw(view(status({ canWatch: true, seen: { at: NOW, app: "Mail" } })));
    expect(html).not.toContain("/api/desktop/seen");
  });
});

describe("after Stop", () => {
  const at = new Date(2026, 0, 1, 13, 52).getTime();
  const stopped = (undone: string | null) => draw(view(status({ state: "stopped", halted: { name: "Amel", at, undone } })));
  test("says who was stopped, when and what was not done, above Allow again", () => {
    for (const [lang, who, named, unnamed, again] of [
      ["en", `Stopped Amel at ${fmtClock(new Date(at))}.`, "Not done: Send.", "Its question was not done.", "Allow again"],
      ["id", `Amel dihentikan pukul ${fmtClock(new Date(at))}.`, "Tidak dikerjakan: Kirim.", "Yang ditanyakannya tidak dikerjakan.", "Izinkan lagi"],
    ] as const) {
      setCurrentLang(lang);
      const html = stopped(lang === "en" ? "Send" : "Kirim");
      expect(html).toContain(`<p class="break-words text-sm text-muted-foreground">${who} ${named}</p>`);
      expect(html.indexOf(who)).toBeLessThan(html.indexOf(`${again}</button>`));
      expect(stopped("")).toContain(`>${who} ${unnamed}</p>`);
      expect(stopped(null)).toContain(`>${who}</p>`);
      expect(draw(view(status({ state: "stopped" })))).not.toContain("Amel");
    }
    setCurrentLang("en");
  });
});

describe("the picture opens in the viewer", () => {
  type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null };
  const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
  const named = (box: unknown, label: string) => all(box as Node).find((n) => n.getAttribute?.("aria-label") === label);
  const body = () => (globalThis as unknown as { document: { body: unknown } }).document.body;
  const src = () => all(named(body(), `Image viewer: ${label}`)!).map((n) => n.getAttribute?.("src")).find(Boolean);
  const click = (n: Node) => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: (e: object) => void };
    flushSync(() => props.onClick({ currentTarget: { focus() {} } }));
  };
  let label = "";

  /** Draws the page, presses the picture and reads the viewer, again after a newer status, then closes it. */
  async function open(first: DesktopStatus, next: DesktopStatus, name: string) {
    label = name;
    setCurrentLang("en");
    const restore = [installTinyDom(), stubDialog()];
    const runs: string[] = [];
    const box = tinyBox();
    const root = createRoot(box);
    const show = (s: DesktopStatus) => flushSync(() => root.render(<DesktopScreen view={view(s)} run={(a) => void runs.push(a)} now={NOW} />));
    try {
      show(first);
      click(named(box, `Enlarge ${name}`)!);
      const opened = src();
      show(next);
      const later = src();
      click(named(body(), "Close")!);
      const closed = named(body(), `Image viewer: ${name}`) === undefined;
      const still = named(box, `Enlarge ${name}`) !== undefined;
      return { opened, later, closed, still, runs };
    } finally {
      flushSync(() => root.unmount());
      await new Promise((r) => setTimeout(r, 30)); // React's last scheduled work still needs the page
      for (const undo of restore.reverse()) undo();
    }
  }
  const asking = (seenAt: number | null) => status({ state: "asking", ask, seen: seenAt === null ? null : { at: seenAt, app: "Mail" } });

  test("the question's: the whole window, kept over a newer read, and nothing is answered", async () => {
    const got = await open(asking(5), asking(9), "The place on screen: Send");
    expect(got).toEqual({ opened: "/api/desktop/seen?at=5", later: "/api/desktop/seen?at=5", closed: true, still: true, runs: [] });
  });
  test("the question's without a window picture: the piece itself", async () => {
    expect((await open(asking(null), asking(null), "The place on screen: Send")).opened).toBe("data:image/jpeg;base64,AAAA");
  });
  test("the still picture lower on the page", async () => {
    const seen = (at: number) => status({ seen: { at, app: "Mail" } });
    const got = await open(seen(NOW - 12_000), seen(NOW - 12_500), "What the agent last saw in Mail, 12 s ago");
    expect(got).toMatchObject({ opened: `/api/desktop/seen?at=${NOW - 12_000}`, later: `/api/desktop/seen?at=${NOW - 12_000}`, closed: true });
  });
});

describe("failures", () => {
  test("stale keeps the last state; an old server says to update", () => {
    setCurrentLang("en");
    const stale = draw(view(status(), { stale: true }));
    expect(stale).toContain("Ready. No agent is using the mouse and keyboard.");
    expect(stale).toContain("Not up to date, trying again.");
    const old = draw(view(status(), { old: true }));
    expect(old).toContain(`Update claude-manager to use ${DESKTOP_NAME}.`);
    expect(buttons(old)).toEqual([]);
  });
});

/** A fake server: each call waits until the test settles it. */
function fake() {
  const calls: { method: string; path: string; body: unknown; signal?: AbortSignal; ok: (v: unknown) => void; fail: (status: number) => void }[] = [];
  const request = (method: string, path: string, body?: unknown, signal?: AbortSignal) =>
    new Promise((ok, reject) => calls.push({ method, path, body, signal, ok, fail: (s) => reject(new ManagersApiError("POST", path, s, "x")) }));
  return { calls, store: createDesktopStore(request as Parameters<typeof createDesktopStore>[0], undefined, STOP_LIMIT) };
}
/** The store's time limit for a Stop in these tests. */
const STOP_LIMIT = 30;
const overLimit = () => new Promise((r) => setTimeout(r, STOP_LIMIT * 2));
const settle = () => new Promise((r) => setTimeout(r, 0));
const loaded = async (s: DesktopStatus) => {
  const f = fake();
  void f.store.refresh();
  f.calls[0]!.ok(s);
  await settle();
  return f;
};

describe("store", () => {
  const STOPPED = { en: "Stopped. No agent can use the Mac.", id: "Dihentikan. Tidak ada agent yang bisa memakai Mac." };
  const STOPPING = { en: "Stopping…", id: "Menghentikan…" };
  const STOP_BUTTON = /<button[^>]*aria-busy="true"[^>]*>(?:(?!<\/button>).)*(?:Stop|Hentikan)<\/button>/;

  for (const lang of ["en", "id"] as const) {
    test(`Stop in ${lang}: Stopping until the answer, one request, and an older read changes nothing`, async () => {
      setCurrentLang(lang);
      const { calls, store } = await loaded(status({ state: "working", ...held }));
      void store.refresh();
      void store.run("stop");
      void store.run("stop");
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/desktop", "GET /api/desktop", "POST /api/desktop/stop"]);
      const stopping = () => {
        const html = draw(store.get());
        expect(html).toContain(STOPPING[lang]);
        expect(html).not.toContain(STOPPED[lang]);
        expect(html).toMatch(STOP_BUTTON);
        expect(store.get().status!.state).toBe("working");
      };
      stopping();
      calls[1]!.ok(status({ state: "working", ...held }));
      await settle();
      stopping();
      calls[2]!.ok(status({ state: "stopped" }));
      await settle();
      expect(store.get().pending.size).toBe(0);
      expect(draw(store.get())).toContain(STOPPED[lang]);
      expect(draw(store.get())).not.toContain(STOPPING[lang]);
      setCurrentLang("en");
    });
  }
  test("a Stop with no answer is given up: the note, the old status, and a button that works", async () => {
    setCurrentLang("en");
    const { calls, store } = await loaded(status({ state: "working", ...held }));
    void store.run("stop");
    await overLimit();
    // The read after it hangs like the Stop did; the note does not wait for it.
    expect(store.get()).toMatchObject({ status: { state: "working" }, note: "stop-failed" });
    expect(store.get().pending.size).toBe(0);
    expect(calls[1]!.signal!.aborted).toBe(true);
    const html = draw(store.get());
    expect(html).toContain("Stop did not work. Press Stop again, or press Esc on the Mac.");
    expect(html).toContain("is using the Mac.");
    expect(html).not.toContain("Stopped.");
    expect(html).not.toContain('aria-busy="true"');
    calls[1]!.ok(status({ state: "stopped" })); // late: changes nothing
    await settle();
    expect(store.get()).toMatchObject({ status: { state: "working" }, note: "stop-failed" });
    void store.run("stop");
    const again = calls.at(-1)!;
    expect(`${again.method} ${again.path}`).toBe("POST /api/desktop/stop");
    again.ok(status({ state: "stopped" }));
    await settle();
    expect(store.get().note).toBeNull();
    expect(draw(store.get())).toContain(STOPPED.en);
    expect(draw(store.get())).not.toContain("Stop did not work");
  });
  test("a late answer of a given-up Stop does not settle the next one", async () => {
    const { calls, store } = await loaded(status({ state: "working", ...held }));
    void store.run("stop");
    await overLimit();
    void store.run("stop");
    calls[1]!.ok(status({ state: "stopped" }));
    await settle();
    expect(store.get().status!.state).toBe("working");
    expect(store.get().pending.has("stop")).toBe(true);
    calls.at(-1)!.ok(status({ state: "stopped" }));
    await settle();
  });
  test("only Stop has the time limit", async () => {
    const { calls, store } = await loaded(status({ state: "stopped" }));
    void store.run("allow");
    await overLimit();
    expect(store.get().pending.has("allow")).toBe(true);
    expect(calls[1]!.signal).toBeUndefined();
    expect(STOP_WAIT_MS).toBe(5_000);
  });
  test("a Stop that fails at once says so at once, and the note goes when a read shows it did stop", async () => {
    setCurrentLang("en");
    const { calls, store } = await loaded(status({ state: "working", ...held }));
    void store.run("stop");
    calls[1]!.fail(500);
    await settle();
    expect(store.get()).toMatchObject({ status: { state: "working" }, note: "stop-failed" });
    expect(draw(store.get())).toContain("press Esc on the Mac");
    calls[2]!.ok(status({ state: "stopped" }));
    await settle();
    expect(store.get()).toMatchObject({ status: { state: "stopped" }, note: null });
  });
  test("while Stop is on its way the question cannot be answered, and a lost line still says Esc", async () => {
    setCurrentLang("en");
    const { store } = await loaded(status({ state: "asking", ask, canAnswer: true, ...held }));
    void store.run("stop");
    const html = renderToStaticMarkup(<DesktopScreen view={store.get()} run={() => {}} now={NOW} lineLost />);
    for (const label of ["Yes, this once", "No"]) expect(html).toMatch(new RegExp(`<button[^>]* disabled=""[^>]*>${label}</button>`));
    expect(html).toContain("Stopping…");
    expect(html).toContain("To stop the agent, press Esc on the Mac.");
    await overLimit();
    expect(draw(store.get())).not.toMatch(/<button[^>]* disabled=""[^>]*>No<\/button>/);
  });
  test("Stop before the first status is no error", async () => {
    const { calls, store } = fake();
    const done = store.run("stop");
    expect(draw(store.get())).not.toContain("Stopped");
    calls[0]!.ok(status({ state: "stopped" }));
    await done;
    expect(store.get().status!.state).toBe("stopped");
  });
  test("a failed read keeps the last state; a 404 marks an old server", async () => {
    const { calls, store } = await loaded(status());
    void store.refresh();
    calls[1]!.fail(500);
    await settle();
    expect(store.get()).toMatchObject({ stale: true, old: false, status: { state: "ready" } });
    void store.refresh();
    calls[2]!.fail(404);
    await settle();
    expect(store.get().old).toBe(true);
  });
  test("an answer sends the id; a question answered elsewhere goes at the next status", async () => {
    const { calls, store } = await loaded(status({ state: "asking", ask }));
    void store.run("answer", { id: "q1", yes: false });
    expect(calls[1]!.body).toEqual({ id: "q1", yes: false });
    calls[1]!.fail(409);
    await settle();
    calls[2]!.ok(status({ state: "working", ...held }));
    await settle();
    expect(store.get().note).toBe("gone");
    expect(draw(store.get())).not.toContain('role="group"');
  });
  test("Allow again on this Mac points to the card until the state changes", async () => {
    const { calls, store } = await loaded(status({ state: "stopped" }));
    void store.run("allow");
    calls[1]!.ok({ card: true });
    await settle();
    calls[2]!.ok(status({ state: "stopped" }));
    await settle();
    expect(store.get().note).toBe("card");
    void store.refresh();
    calls[3]!.ok(status());
    await settle();
    expect(store.get().note).toBeNull();
  });
  test("Set it up installs once, then reads the status; a failure says why", async () => {
    setCurrentLang("en");
    const calls: string[] = [];
    let fail = false;
    const request = async (method: string, path: string) => (calls.push(`${method} ${path}`), status({ state: "off", hint: "no-service" }));
    const store = createDesktopStore(request as Parameters<typeof createDesktopStore>[0], async () => {
      calls.push("install");
      if (fail) throw new Error("launchctl said no");
    });
    await store.refresh();
    await Promise.all([store.run("setup"), store.run("setup")]);
    expect(calls).toEqual(["GET /api/desktop", "install", "GET /api/desktop"]);
    expect(store.get().setupError).toBeNull();
    fail = true;
    await store.run("setup");
    expect(draw(store.get())).toContain("set up background running. launchctl said no.");
  });
  test("the card note names the button on the card", () => {
    setCurrentLang("en");
    expect(draw(view(status({ state: "stopped" }), { note: "card" }))).toContain("Now click Yes on the card");
    setCurrentLang("id");
    expect(draw(view(status({ state: "stopped" }), { note: "card" }))).toContain("Sekarang klik Ya di kartu");
    setCurrentLang("en");
  });
  test("reads every second only while something is going on", () => {
    for (const state of ["needs-grant", "working", "asking", "paused"] as const) expect(pollMs(status({ state }))).toBe(1000);
    for (const state of ["off", "ready", "stopped", "locked", "unsupported"] as const) expect(pollMs(status({ state }))).toBe(5000);
  });
});

test("#/desktop shows the page", async () => {
  await preloadAt("#/desktop");
  const el = renderPage({ path: "/desktop", params: new URLSearchParams() }, { since: "", range: "30d", dataVersion: 0 });
  expect(renderToStaticMarkup(<>{el}</>)).toContain(DESKTOP_NAME);
});

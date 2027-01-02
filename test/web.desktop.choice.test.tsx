import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { useSyncExternalStore } from "react";
import type { DesktopStatus, State } from "../src/desktop/desktop.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { Panel } from "../src/web/components/panel.tsx";
import { askLine, createDesktopStore, type DesktopView, type PageStatus, pollMs } from "../src/web/lib/desktop.ts";
import { NEED_SAY } from "../src/web/lib/host.say.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { DesktopScreen } from "../src/web/pages/desktop.page.tsx";
import { installTinyDom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// The cards of "When does the agent ask first?" and the page's words for a question by what it leads to.
const HEADING = "When does the agent ask first?";

const status = (over: Partial<DesktopStatus> = {}): DesktopStatus => ({
  state: "ready", grants: { ax: true, screen: true }, lost: null, hint: null, user: null, since: null, queue: [], action: null, ask: null, notDone: null, canAnswer: false, canWatch: false, seen: null, halted: null, behind: null, away: null, ...over,
});
const view = (s: PageStatus | null, over: Partial<DesktopView> = {}): DesktopView => ({ status: s, stale: false, old: false, pending: new Set(), opened: null, note: null, setupError: null, ...over });
const draw = (v: DesktopView) => renderToStaticMarkup(<DesktopScreen view={v} run={() => {}} now={0} />);
/** [chosen, disabled] of each card's radio. */
const radios = (html: string) => [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(([input]) => [input.includes("checked="), input.includes("disabled=")]);

afterEach(() => setCurrentLang("en"));

describe("the cards", () => {
  test("off promises a question only when one would come", () => {
    expect(draw(view(status({ state: "off", asks: "risky" })))).toContain("they ask before paying");
    expect(draw(view(status({ state: "off", asks: "nothing" })))).not.toContain("they ask before");
    setCurrentLang("id");
    expect(draw(view(status({ state: "off", asks: "nothing" })))).toContain("Agent bisa memakai mouse dan keyboard Mac ini, dan Anda melihatnya.");
  });

  test.each(["off", "unsupported"] as State[])("none while %s, unknown or old", (state) => {
    expect(draw(view(status({ state })))).not.toContain(HEADING);
    expect(draw(view(null))).not.toContain(HEADING);
    expect(draw(view(status(), { old: true }))).not.toContain(HEADING);
  });

  test.each(["needs-grant", "ready", "working", "paused", "asking", "stopped", "locked"] as State[])("three while %s, the default chosen", (state) => {
    const html = draw(view(status({ state })));
    expect(html).toContain(`aria-label="${HEADING}"`);
    expect(html).toContain(`>${HEADING}</span>`);
    const cards = html.match(/<label.*?<\/label>/gs)!;
    ["Only risky steps you did not ask for", "Every risky step", "Almost never"].forEach((title, i) => expect(cards[i]).toContain(title));
    expect(cards.map((card) => card.includes("default"))).toEqual([true, false, false]);
    for (const card of cards) expect(card).toMatch(/^<label class="[^"]*\bitems-start\b/); // the radio stays beside the title, not stretched to the card's middle
    for (const old of ["Ask me before", "Risky things I did not ask for", "Everything risky or unknown", ">Nothing<"]) expect(html).not.toContain(old);
    expect(radios(html)).toEqual([[true, false], [false, false], [false, false]]);
  });

  test("the default card says what is still asked, and a file he ordered is not on that list", () => {
    for (const [lang, end] of [["en", "Still asked: payments, and risky steps you did not ask for or that are not clear."], ["id", "Yang tetap ditanyakan: pembayaran, dan langkah berisiko yang tidak Anda minta atau belum jelas."]] as const) {
      setCurrentLang(lang);
      const html = draw(view(status()));
      expect(html).toContain(end);
      for (const old of ["adding a file", "memasukkan file"]) expect(html).not.toContain(old);
    }
  });

  test("only a leading title reads as strongly as the cards' own", () => {
    const head = (lead?: boolean) => renderToStaticMarkup(<Panel title="T" lead={lead}>x</Panel>).match(/<h2 class="([^"]*)"/)![1];
    expect(head()).toBe("text-[13px] font-medium text-muted-foreground");
    expect(head(true)).toBe("text-sm font-medium text-foreground");
  });

  test("in Indonesian, with the stored choice", () => {
    setCurrentLang("id");
    const html = draw(view(status({ asks: "nothing" })));
    for (const text of ["Kapan agent bertanya dulu?", "Hanya langkah berisiko yang tidak Anda minta", "bawaan", "Setiap langkah berisiko", "Hampir tidak pernah"]) expect(html).toContain(text);
    for (const old of ["Tanya saya sebelum", "Hal berisiko yang tidak saya minta", "Semua yang berisiko atau tidak dikenal"]) expect(html).not.toContain(old);
    expect(radios(html).map(([on]) => on)).toEqual([false, false, true]);
  });

  test("while the card is open the old choice stays chosen, with one line that names the card's own button", () => {
    const swift = readFileSync(new URL("../native/desktop/Card.swift", import.meta.url), "utf8");
    for (const [lang, yes, line] of [["en", "Yes", "Click Yes on the card that appeared on this Mac."], ["id", "Ya", "Klik Ya di kartu yang muncul di layar Mac ini."]] as const) {
      setCurrentLang(lang);
      expect(swift).toContain(`"${yes}"`);
      const html = draw(view({ ...status({ asks: "unknown" }), choosing: true }));
      expect(html.match(/<label.*?<\/label>/gs)!.map((card) => card.includes(line))).toEqual([false, false, true]); // in the card he pressed
      expect(radios(html)).toEqual([[false, false], [true, false], [false, false]]);
      expect(draw(view(status({ asks: "unknown" })))).not.toContain(line);
    }
    expect(pollMs({ ...status(), choosing: true })).toBe(1000);
  });

  test("on this Mac: nothing is never shown as chosen before the click; the line comes and goes with the status", async () => {
    const calls: { ok: (v: unknown) => void; fail: (code: string) => void }[] = [];
    const store = createDesktopStore(((_m: string, path: string) =>
      new Promise((ok, reject) => calls.push({ ok: ok as (v: unknown) => void, fail: (code) => reject(new ManagersApiError("POST", path, 409, "x", false, false, code)) }))) as Parameters<typeof createDesktopStore>[0]);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const line = "on the card that appeared on this Mac.";
    void store.refresh();
    calls[0]!.ok(status());
    await tick();
    void store.run("choose", { ask: "nothing" });
    calls[1]!.ok({ card: true });
    await tick();
    calls[2]!.ok({ ...status(), choosing: true });
    await tick();
    expect(store.get().note).toBeNull();
    expect(draw(store.get())).toContain(line);
    void store.refresh();
    calls[3]!.ok(status({ asks: "nothing" }));
    await tick();
    expect(draw(store.get())).not.toContain(line);
    expect(radios(draw(store.get())).map(([on]) => on)).toEqual([false, false, true]);

    const warn = spyOn(console, "warn").mockImplementation(() => {});
    void store.run("choose", { ask: "nothing" });
    calls[4]!.fail("question-open");
    await tick();
    calls[5]!.ok(status());
    await tick();
    warn.mockRestore();
    expect(draw(store.get())).toContain("Another question is open on this Mac. Answer it first, then choose again.");
  });

  test.each([[true, [false, false, true]], [false, [true, false, false]]])("one press saves at once (paired device: %p); a failure brings the old one back with the notice", async (canAnswer, whileSaved) => {
    const restore = [installTinyDom(), stubDialog()];
    await Lightbox.preload();
    const calls: { method: string; path: string; body: unknown; ok: (v: unknown) => void; fail: () => void }[] = [];
    const request = (method: string, path: string, body?: unknown) =>
      new Promise((ok, reject) => calls.push({ method, path, body, ok, fail: () => reject(new ManagersApiError("POST", path, 500, "x")) }));
    const warn = console.warn;
    console.warn = () => {};
    const store = createDesktopStore(request as Parameters<typeof createDesktopStore>[0]);
    function Page() {
      const v = useSyncExternalStore(store.subscribe, store.get, store.get);
      return <DesktopScreen view={v} run={(a, b) => void store.run(a, b)} now={0} />;
    }
    const box = tinyBox();
    const root = createRoot(box);
    const settle = () => new Promise((r) => setTimeout(r, 0));
    type Input = { checked: boolean; disabled: boolean; onChange: () => void };
    const inputs = (n: object): Input[] => {
      const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as (Input & { type?: string }) | undefined;
      return props?.type === "radio" ? [props] : ((n as { childNodes: object[] }).childNodes.flatMap(inputs));
    };
    const chosen = () => inputs(box).map((i) => i.checked);
    try {
      void store.refresh();
      calls[0]!.ok(status({ asks: "risky", canAnswer }));
      await settle();
      flushSync(() => root.render(<Page />));
      expect(chosen()).toEqual([true, false, false]);

      flushSync(() => inputs(box)[2]!.onChange());
      await settle();
      expect(calls.slice(1).map((c) => [c.method, c.path, c.body])).toEqual([["POST", "/api/desktop/choose", { ask: "nothing" }]]);
      expect(chosen()).toEqual(whileSaved);
      expect(inputs(box).map((i) => i.disabled)).toEqual([true, true, true]);

      calls[1]!.fail();
      await settle();
      calls[2]!.ok(status({ asks: "risky" }));
      await settle();
      expect(chosen()).toEqual([true, false, false]);
      expect(inputs(box).map((i) => i.disabled)).toEqual([false, false, false]);
      expect(box.textContent).toContain("That did not work. Try again in a moment.");
    } finally {
      flushSync(() => root.unmount());
      await settle(); // React's left-over work still looks for `window`
      console.warn = warn;
      restore.reverse().forEach((r) => r());
    }
  });
});

describe("the question on the page and in Needs you", () => {
  afterAll(() => setCurrentLang("en"));

  test("says what the press leads to", () => {
    for (const [lang, title] of [["en", "Send in Telegram?"], ["id", "Kirim di Telegram?"]] as const) {
      setCurrentLang(lang);
      expect(askLine("click", "", "Telegram", "send")).toBe(title);
      expect(NEED_SAY(lang)["desktop-click"]!({ agent: null, verb: "click", name: "", app: "Telegram", leads: "send" }).detail).toBe(title);
      const ask = { id: "q", key: "k", agent: { id: "a", name: "Theo" }, verb: "click" as const, risk: "send" as const, leads: "send" as const, name: "", app: "Telegram", at: 0, until: 1 };
      expect(draw(view(status({ state: "asking", ask })))).toContain(title);
    }
  });

  test("a question that only closes something names what closes, not what has the keyboard", () => {
    for (const [lang, title] of [["en", "Quit Terminal?"], ["id", "Tutup aplikasi Terminal?"]] as const) {
      setCurrentLang(lang);
      expect(askLine("key", "shell", "Terminal", "program")).toBe(title);
      expect(NEED_SAY(lang)["desktop-click"]!({ agent: null, verb: "key", name: "shell", app: "Terminal", leads: "program" }).detail).toBe(title);
      const ask = { id: "q", key: "k", agent: { id: "a", name: "Theo" }, verb: "key" as const, risk: "protected-app" as const, leads: "program" as const, closes: "program" as const, name: "shell", app: "Terminal", at: 0, until: 1 };
      expect(draw(view(status({ state: "asking", ask })))).toContain(title);
    }
  });

  test("a consequence this page does not know reads as today", () => {
    expect(askLine("click", "Send", "Mail", "boom" as never)).toBe('Click "Send" in Mail?');
    expect(NEED_SAY("en")["desktop-click"]!({ agent: null, verb: "click", name: "Send", app: "Mail", leads: "boom" }).detail).toBe('Click "Send" in Mail?');
  });
});

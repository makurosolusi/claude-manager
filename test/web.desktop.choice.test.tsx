import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { useSyncExternalStore } from "react";
import type { DesktopStatus, State } from "../src/desktop/desktop.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { Panel } from "../src/web/components/panel.tsx";
import { askLine, createDesktopStore, type DesktopView } from "../src/web/lib/desktop.ts";
import { NEED_SAY } from "../src/web/lib/host.say.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { DesktopScreen } from "../src/web/pages/desktop.page.tsx";
import { installTinyDom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// The cards of "When does the agent ask first?" and the page's words for a question by what it leads to.
const HEADING = "When does the agent ask first?";

const status = (over: Partial<DesktopStatus> = {}): DesktopStatus => ({
  state: "ready", grants: { ax: true, screen: true }, lost: null, hint: null, user: null, since: null, queue: [], action: null, ask: null, notDone: null,canWatch: false, seen: null, halted: null, behind: null, away: null, ...over,
});
const view = (s: DesktopStatus | null, over: Partial<DesktopView> = {}): DesktopView => ({ status: s, stale: false, old: false, pending: new Set(), opened: null, note: null, setupError: null, ...over });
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

  test("the status of an older server, with fields that are gone, draws the same", () => {
    const older = { ...status({ asks: "unknown" }), canAnswer: false, choosing: true };
    expect(draw(view(older))).toBe(draw(view(status({ asks: "unknown" }))));
  });

  test("one press looks chosen and saves at once; a failure brings the old one back with the notice", async () => {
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
      calls[0]!.ok(status({ asks: "risky" }));
      await settle();
      flushSync(() => root.render(<Page />));
      expect(chosen()).toEqual([true, false, false]);

      flushSync(() => inputs(box)[2]!.onChange());
      await settle();
      expect(calls.slice(1).map((c) => [c.method, c.path, c.body])).toEqual([["POST", "/api/desktop/choose", { ask: "nothing" }]]);
      expect(chosen()).toEqual([false, false, true]);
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

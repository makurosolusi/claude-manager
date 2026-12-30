import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { COMPANION_KEY, COMPANION_MIGRATED_KEY, setCompanionMinimized, type CompanionMode } from "../src/web/components/companion.layer.tsx";
import { useConversation } from "../src/web/components/conversation.button.tsx";
import { PresencePill } from "../src/web/components/presence.pill.tsx";
import { COMPOSER_SELECTOR, TalkPill } from "../src/web/components/talk.pill.tsx";
import { HeaderTools } from "../src/web/components/workspace.header.more.tsx";
import { Topbar } from "../src/web/components/shell.topbar.tsx";
import { COMPOSER_ID } from "../src/web/components/workspace.composer.tsx";
import * as app from "../src/web/lib/conversation.app.ts";
import { FULL_PICTURE_SELECTOR } from "../src/web/lib/layers.ts";
import { ariaKeys } from "../src/web/lib/shortcuts.keys.ts";

// T-2469: a running talk always has exactly one sign on screen: the companion's face, its own chat, or this pill.

const g = globalThis as unknown as Record<string, unknown>;
const OFF: app.AppConversation = { boundId: "m1", centralId: "c1", activeId: "m1", state: "off", hearing: false, live: "", note: null, pause: null, popOut: false };
let conv: app.AppConversation;
let stage: { chat: string | null; covered: boolean; picture: boolean };
let box: HTMLElement, root: Root, ended: number;
let undo: (() => void)[] = [];
const watchers = new Set<() => void>();
const changed = () => flushSync(() => watchers.forEach((f) => f()));

/** A chat with its voice button, as the composer mounts it. */
function Chat({ id }: { id: string }) {
  useConversation({ managerId: id } as Parameters<typeof useConversation>[0]);
  return null;
}
const draw = () => flushSync(() => root.render(<><TalkPill /><PresencePill />{stage.chat && <Chat key={stage.chat} id={stage.chat} />}</>));
const html = () => markupOf(box);
const pill = () => html().includes("data-talk-pill");
const start = (mode: CompanionMode, state: app.AppConversation["state"] = "listening") => {
  localStorage.setItem(COMPANION_KEY, mode);
  localStorage.setItem(COMPANION_MIGRATED_KEY, "1");
  conv = { ...conv, state };
  draw();
};

beforeEach(() => {
  conv = OFF;
  ended = 0;
  stage = { chat: null, covered: false, picture: false };
  undo = [installTinyDom()];
  const swap = (on: Record<string, unknown>, next: Record<string, unknown>) => {
    const old = Object.keys(next).map((k) => [k, Object.getOwnPropertyDescriptor(on, k)] as const);
    Object.assign(on, next);
    undo.push(() => { for (const [k, d] of old) { if (d) Object.defineProperty(on, k, d); else delete on[k]; } });
  };
  const kept = new Map<string, string>();
  const heard = new Map<string, Set<(e: Event) => void>>();
  swap(g, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }, MutationObserver: class {
    constructor(private f: () => void) {}
    observe() { watchers.add(this.f); }
    disconnect() { watchers.delete(this.f); }
  } });
  swap(window as unknown as Record<string, unknown>, {
    addEventListener: (type: string, f: (e: Event) => void) => void heard.set(type, (heard.get(type) ?? new Set()).add(f)),
    removeEventListener: (type: string, f: (e: Event) => void) => void heard.get(type)?.delete(f),
    dispatchEvent: (e: Event) => { heard.get(e.type)?.forEach((f) => f(e)); return true; },
  });
  swap(document as unknown as Record<string, unknown>, {
    querySelector: (q: string) => (q === FULL_PICTURE_SELECTOR && stage.picture ? {} : null),
    querySelectorAll: (q: string) => (q === COMPOSER_SELECTOR && stage.chat ? [{ closest: () => (stage.covered ? {} : null) }] : []),
  });
  const spies = [
    spyOn(app, "useAppConversation").mockImplementation(() => conv),
    spyOn(app, "stopConversation").mockImplementation(() => { ended++; conv = { ...conv, state: "off" }; }),
  ];
  undo.push(() => spies.forEach((s) => s.mockRestore()));
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => {
  flushSync(() => root.unmount());
  setCurrentLang("en");
  await Bun.sleep(20); // React's scheduler still reads window
  for (const f of undo.reverse()) f();
  watchers.clear();
});

describe("where the talk shows", () => {
  test.each(["min", "off"] as const)("companion %s, another page: the state word and End; End ends the talk and the pill goes", (mode) => {
    start(mode);
    expect(html()).toMatch(/role="status"[^>]*>Listening…</);
    expect(html().match(/aria-label="End conversation"/g)).toHaveLength(1);
    press(box, "End conversation");
    draw();
    expect(ended).toBe(1);
    expect(pill()).toBe(false);
  });

  test("companion shown: no pill; minimized and brought back, it follows", () => {
    start("on");
    expect(pill()).toBe(false);
    flushSync(() => setCompanionMinimized(true));
    expect(pill()).toBe(true);
    flushSync(() => setCompanionMinimized(false));
    expect(pill()).toBe(false);
  });

  test("a full-screen picture hides the companion: the pill, until it closes", () => {
    start("on");
    stage.picture = true;
    changed();
    expect(pill()).toBe(true);
    stage.picture = false;
    changed();
    expect(pill()).toBe(false);
  });

  test("the talk's own chat shows it; another manager's chat, or its own folded away, does not", () => {
    stage.chat = "m1";
    start("min");
    expect(pill()).toBe(false);
    stage.covered = true;
    changed();
    expect(pill()).toBe(true);
    stage.covered = false;
    changed();
    expect(pill()).toBe(false);
    stage.chat = "m2";
    draw();
    expect(pill()).toBe(true);
  });

  test("popped out: that window shows the talk", () => {
    conv = { ...conv, popOut: true };
    start("on");
    expect(pill()).toBe(false);
  });

  test("the composer's id is the one the pill looks for", () => expect(COMPOSER_SELECTOR).toBe(`#${COMPOSER_ID}`));
});

describe("the pill", () => {
  test.each([["m1", "#/workspace?chat=m1"], ["c1", "#/central"]] as const)("the word of a talk with %s opens %s", (activeId, href) => {
    conv = { ...conv, activeId };
    start("off");
    expect(html()).toContain(`href="${href}`);
  });

  test("End names the shortcut that ends the talk", () => {
    start("min");
    expect(ariaKeys("endConversation")).toBeDefined();
    expect(html()).toContain(`aria-keyshortcuts="${ariaKeys("endConversation")}" aria-label="End conversation"`);
  });

  test("the width is that of the widest state, whatever the state is", () => {
    const held = () => [...html().matchAll(/<SPAN aria-hidden="true" class="invisible[^>]*>([^<]*)</g)].map((m) => m[1]);
    start("min");
    const words = held();
    expect(words).toHaveLength(9);
    expect(words).toContain("Waiting for the reply…");
    start("min", "speaking");
    expect(held()).toEqual(words);
    expect(html()).toMatch(/role="status"[^>]*>Speaking…</);
  });

  test("Indonesian; paused is short and not tinted; targets have a phone's height", () => {
    setCurrentLang("id");
    start("min");
    expect(html()).toMatch(/role="status"[^>]*>Mendengarkan…</);
    expect(html()).toContain("bg-tone-info/10");
    start("min", "paused");
    expect(html()).toMatch(/role="status"[^>]*>Dijeda</);
    expect(html()).not.toContain("bg-tone-info/10");
    for (const name of ['aria-label="Akhiri percakapan"', "max-sm:h-11", "max-sm:size-touch"]) expect(html()).toContain(name);
  });

  test("on a phone it takes the place of the minimized face, which comes back when the talk ends", () => {
    start("min", "off");
    const before = html();
    expect(before).toContain("sm:hidden");
    start("min", "listening");
    expect(html()).not.toMatch(/class="[^"]*(?<!max-)sm:hidden/);
    start("min", "off");
    expect(html()).toBe(before);
  });

  test("first in the top bar's row and in the workspace header; without a talk not there", () => {
    const top = () => renderToStaticMarkup(<Topbar route={{ path: "/tasks", params: new URLSearchParams() }} range="7d" meta={undefined} dataVersion={0} menuOpen={false} onMenu={() => {}} onSearch={() => {}} />);
    const tools = () => renderToStaticMarkup(<HeaderTools live={false} overview={{ open: false, docked: false, toggle: () => {} }} openBoard={() => {}} />);
    start("min");
    for (const part of [top, tools]) expect(part()).toMatch(/<div class="[^"]*">\s*<div role="group" aria-label="Voice conversation"/);
    start("min", "off");
    for (const part of [top, tools]) expect(part()).not.toContain("data-talk-pill");
  });
});

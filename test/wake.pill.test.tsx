import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { COMPOSER_SELECTOR } from "../src/web/components/talk.pill.tsx";
import { WakeNotice } from "../src/web/components/wake.notice.tsx";
import { WakePill, WakeSign } from "../src/web/components/wake.pill.tsx";
import * as talk from "../src/web/lib/conversation.app.ts";
import * as rows from "../src/web/lib/managers.list.store.ts";
import * as app from "../src/web/lib/wake.app.ts";

// The header's sign that the page listens for "hai manager" (T-2760), and its key.

const g = globalThis as unknown as Record<string, unknown>;
let wake: app.Wake;
let who: string | null;
let stage: { chat: boolean; covered: boolean; talking: boolean };
let box: HTMLElement, root: Root, toggled: number, turnedOff: number, dismissed: number;
let heard: Set<(e: unknown) => void>;
let undo: (() => void)[] = [];
const watchers = new Set<(list: unknown[]) => void>();
const changed = () => flushSync(() => watchers.forEach((f) => f([])));
const draw = (pills = 1) => flushSync(() => root.render(<>{Array.from({ length: pills }, (_, i) => <WakePill key={i} />)}</>));
const html = () => markupOf(box);
const pill = () => html().includes("data-wake-pill");
const key = (over: Partial<KeyboardEvent> = {}) => {
  let stopped = false;
  heard.forEach((f) => f({ code: "KeyH", key: "H", altKey: true, shiftKey: true, metaKey: false, ctrlKey: false, repeat: false, preventDefault: () => { stopped = true; }, ...over }));
  return stopped;
};

beforeEach(() => {
  wake = { on: true, state: "waiting", note: null };
  who = null;
  stage = { chat: false, covered: false, talking: false };
  toggled = turnedOff = dismissed = 0;
  heard = new Set();
  undo = [installTinyDom()];
  const swap = (on: Record<string, unknown>, next: Record<string, unknown>) => {
    const old = Object.keys(next).map((k) => [k, Object.getOwnPropertyDescriptor(on, k)] as const);
    Object.assign(on, next);
    undo.push(() => { for (const [k, d] of old) { if (d) Object.defineProperty(on, k, d); else delete on[k]; } });
  };
  swap(g, { MutationObserver: class {
    constructor(private f: (list: unknown[]) => void) {}
    observe() { watchers.add(this.f); }
    disconnect() { watchers.delete(this.f); }
  } });
  swap(window as unknown as Record<string, unknown>, {
    addEventListener: (type: string, f: (e: unknown) => void) => { if (type === "keydown") heard.add(f); },
    removeEventListener: (type: string, f: (e: unknown) => void) => { if (type === "keydown") heard.delete(f); },
  });
  swap(document as unknown as Record<string, unknown>, {
    querySelectorAll: (q: string) => (q === COMPOSER_SELECTOR && stage.chat ? [{ closest: () => (stage.covered ? {} : null) }] : []),
  });
  const spies = [
    spyOn(app, "useWake").mockImplementation(() => wake),
    spyOn(app, "useHearer").mockImplementation(() => who),
    spyOn(rows, "useManagerRows").mockImplementation(() => null),
    spyOn(app, "toggleWake").mockImplementation(() => { toggled++; }),
    spyOn(app, "turnOffWake").mockImplementation(() => { turnedOff++; }),
    spyOn(app, "dismissWakeNote").mockImplementation(() => { dismissed++; }),
    spyOn(talk, "useAppConversation").mockImplementation(() => ({ state: stage.talking ? "listening" : "off" }) as talk.AppConversation),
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

describe("where the sign shows", () => {
  test("no message box in sight: the words and Turn off; back in a chat it goes", () => {
    draw();
    expect(html()).toMatch(/role="status"[^>]*>Waiting for “hai manager”</);
    press(box, "Turn off: Call the manager");
    expect([turnedOff, toggled]).toEqual([1, 0]); // also while the browser waits for a click, where the ear itself would start it
    stage.chat = true;
    changed();
    expect(pill()).toBe(false);
    stage.covered = true;
    changed();
    expect(pill()).toBe(true);
  });

  test("off, or a Conversation runs: nothing", () => {
    wake = { on: false, state: "off", note: null };
    draw();
    expect(pill()).toBe(false);
    wake = { on: true, state: "aside", note: null };
    stage.talking = true;
    draw();
    expect(pill()).toBe(false);
  });
});

describe("what he must know where no message box shows it", () => {
  const LOST = { text: "Not sent, your words are kept in the chat box.", href: "#/workspace?chat=m-two", link: "Open chat" };
  const shown = () => markupOf(document.body);
  const notice = (next: Partial<app.Wake>) => { wake = { ...wake, ...next }; flushSync(() => root.render(<WakeNotice />)); };

  test("a message that did not go out: the words and the way to them, until he closes it; also with the ear switched off", () => {
    notice({ note: null });
    expect(shown()).not.toContain(LOST.text);
    notice({ note: LOST });
    expect(shown()).toContain(LOST.text);
    press(document.body, "Open chat");
    expect([location.hash, dismissed]).toEqual([LOST.href, 1]);
    notice({ on: false, state: "failed", note: { text: "The microphone is blocked", href: null } });
    expect(shown()).toContain("The microphone is blocked");
    expect(shown()).not.toContain("Open chat");
  });

  test("words that wait for the dashboard are news, words that went out good news; neither is a warning", () => {
    const tone = () => /class="[^"]*tone-(\w+)/.exec(shown())?.[1];
    notice({ note: LOST });
    const warning = tone();
    notice({ note: { text: "Not sent yet", href: null, kind: "held" } });
    const held = tone();
    notice({ note: { text: "Sent", href: null, kind: "sent" } });
    expect([warning, held, tone()]).toEqual(["warning", "info", "success"]);
  });

  test("a message box in sight shows it itself", () => {
    stage.chat = true;
    notice({ note: LOST });
    expect(shown()).not.toContain(LOST.text);
    stage.covered = true;
    changed();
    expect(shown()).toContain(LOST.text);
  });
});

describe("the sign's words", () => {
  const sign = (state: app.WakeState, note: app.Wake["note"] = null) => renderToStaticMarkup(<WakeSign wake={{ state, note }} onOff={() => {}} />);
  const said = (state: app.WakeState) => /role="status"[^>]*>([^<]*)</.exec(sign(state))?.[1];

  test("each state says its own, in both languages; nothing is cut and a phone keeps the ear and the button", () => {
    expect((["starting", "waiting", "called", "writing", "sending", "click", "aside", "elsewhere", "failed"] as const).map(said)).toEqual([
      "Waiting for “hai manager”", "Waiting for “hai manager”", "Go ahead, I&#x27;m listening", "Writing down…", "Sending…", "Click once to listen",
      "Waits while the microphone is in use", "Another tab is listening", "Not listening",
    ]);
    setCurrentLang("id");
    expect(said("waiting")).toBe("Menunggu “hai manager”");
    expect(sign("waiting")).toContain(">Matikan<");
    expect(sign("waiting")).toContain("max-sm:sr-only");
    expect(sign("waiting")).toContain("max-sm:h-11");
  });

  test("it names who hears him, also in Indonesian; the states without a listener name nobody", () => {
    const by = (state: app.WakeState) => /role="status"[^>]*>([^<]*)</.exec(renderToStaticMarkup(<WakeSign wake={{ state, note: null }} who="Amel" onOff={() => {}} />))?.[1];
    expect((["waiting", "called", "writing", "sending", "aside", "failed"] as const).map(by)).toEqual([
      "Amel waits for “hai manager”", "Go ahead, Amel is listening", "Writing down…", "Sending to Amel…", "Waits while the microphone is in use", "Not listening",
    ]);
    setCurrentLang("id");
    expect((["waiting", "called", "sending"] as const).map(by)).toEqual(["Amel menunggu “hai manager”", "Silakan, Amel mendengarkan", "Mengirim ke Amel…"]);
    who = "Amel";
    draw();
    expect(html()).toContain("Amel menunggu");
  });

  test("quiet states are not tinted; a failure keeps its reason in the title", () => {
    expect(sign("waiting")).toContain("bg-tone-info/10");
    for (const state of ["aside", "elsewhere", "failed"] as const) expect(sign(state)).not.toContain("bg-tone-info/10");
    expect(sign("failed", { text: "The microphone is blocked", href: null })).toContain('title="The microphone is blocked"');
  });
});

describe("the key", () => {
  test("Alt+Shift+H switches it once, however many headers are mounted, on or off", () => {
    wake = { on: false, state: "off", note: null };
    draw(2);
    expect(heard.size).toBe(1);
    expect(key()).toBe(true);
    expect(toggled).toBe(1);
    key({ repeat: true });
    key({ shiftKey: false });
    expect(toggled).toBe(1);
    draw(0);
    expect(heard.size).toBe(0);
  });
});

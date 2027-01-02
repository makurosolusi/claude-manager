import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { earMuted, earReads, resetReads, start } from "../src/web/lib/wake.reads.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { VoiceButton, VoiceMenu, VoiceNote, VoiceToggles } from "../src/web/components/voice.button.tsx";
import { applyFrame, REPLIES_SAY, viewOf,VOICE_KEY_HREF, type RepliesState, type RepliesView } from "../src/web/lib/voice.replies.ts";

const noop = () => {};
const render = (view: RepliesView | null, setUp?: string) => renderToStaticMarkup(createElement(VoiceMenu, { replies: { view, turnOn: noop, turnOff: noop }, setUp }));
const on: RepliesView = { on: true, ready: true, why: null, idle: false };
const frame = (o: Record<string, unknown>) => ({ type: "voiceMode", id: "e1", managerId: "m1", scope: "web", on: true, ready: true, at: 1, ...o });

describe("voice replies in the voice menu", () => {
  test("the entry says in words whether answers are read aloud, with a 44 px phone tap area", () => {
    const html = render(on);
    expect(html).toContain('aria-label="Voice replies: on, answers are read aloud"');
    expect(html).toContain("min-h-11");
    expect(render({ ...on, on: false })).toContain('aria-label="Voice replies: off"');
  });

  test("on while voice doesn't work here yet: a calm line with a link to the Voice page, and it can still be turned off", () => {
    const html = render({ ...on, ready: false, why: "add the speech key in Settings" }, VOICE_KEY_HREF);
    expect(html).toContain(`href="${VOICE_KEY_HREF}"`);
    expect(VOICE_KEY_HREF).toBe("#/settings/voice");
    expect(html).toContain("Voice doesn&#x27;t work on this computer yet.");
    expect(html).not.toContain("speech key");
    expect(html).toContain('aria-label="Voice replies: on, once voice is set up"');
  });

  test("an unknown host has no entry; set-up is not mentioned when nothing is missing", () => {
    expect(render(null)).not.toContain("Voice replies");
    expect(render(on)).not.toContain("set up");
  });

  test("the entry turns it on when off and off when on", () => {
    const calls: string[] = [];
    const press = (view: RepliesView) => {
      const menu = VoiceMenu({ replies: { view, turnOn: () => calls.push("on"), turnOff: () => calls.push("off") } }) as unknown as { props: { children: ({ props: { name?: string; onSelect: () => void } } | false | undefined)[] } };
      const entry = menu.props.children.find((c) => c && c.props.name === "Voice replies");
      if (entry) entry.props.onSelect();
    };
    press({ ...on, on: false });
    press(on);
    expect(calls).toEqual(["on", "off"]);
  });

  test("the conversation row does not repeat its title in the text under it", () => {
    const menu = () => renderToStaticMarkup(createElement(VoiceMenu, { conversation: { busy: false, start: noop }, replies: { view: null, turnOn: noop, turnOff: noop } }));
    expect(menu()).toContain(">I listen, send what you say and read the reply aloud, until you press End</p>");
    try {
      setCurrentLang("id");
      expect(menu()).toContain(">Saya mendengar, mengirim ucapan Anda, dan membacakan balasan, sampai Anda menekan Akhiri</p>");
    } finally { setCurrentLang("en"); }
  });

  test("a quiet-stretch switch-off says so in plain words, until it is closed", () => {
    const html = renderToStaticMarkup(createElement(VoiceNote, { text: REPLIES_SAY("en").idle, href: null, onDismiss: noop }));
    expect(html).toContain("Voice replies turned off after a quiet stretch");
    expect(html).toContain('aria-label="Dismiss"');
  });
});

describe("conversation and voice replies beside the microphone", () => {
  const conversation = { busy: false, start: noop };
  const buttons = (view: RepliesView | null, conv: typeof conversation | undefined = conversation) => renderToStaticMarkup(createElement(VoiceToggles, { conversation: conv, replies: { view, turnOn: noop, turnOff: noop } }));
  const tags = (html: string) => html.match(/<button[^>]*>/g) ?? [];

  test("each is its own button; voice replies says whether it is on, to eyes and screen readers", () => {
    const [conv, replies] = tags(buttons(on));
    expect(conv).toContain('aria-label="Conversation"');
    expect(replies).toContain('aria-label="Voice replies: on, answers are read aloud"');
    expect(replies).toContain('aria-pressed="true"');
    expect(replies).toContain("bg-tone-info-bg");
    const off = tags(buttons({ ...on, on: false }))[1]!;
    expect(off).toContain('aria-pressed="false"');
    expect(off).not.toContain("bg-tone-info-bg");
  });

  test("a phone shows both buttons, or neither when the two wait under the arrow", () => {
    for (const b of tags(buttons(on))) expect(b).not.toContain("max-sm:hidden");
    for (const b of tags(buttons({ ...on, on: false }))) expect(b).toContain("max-sm:hidden");
  });

  test("a click turns replies on or off; before voice works it opens the voice settings instead", () => {
    const calls: string[] = [];
    const click = (view: RepliesView) => {
      let press = noop;
      const Probe = () => { // it reads its key with a hook, so it is called while something renders
        const toggles = VoiceToggles({ replies: { view, turnOn: () => calls.push("on"), turnOff: () => calls.push("off") } }) as unknown as { props: { children: (false | undefined | { props: { children: { props: { onClick: () => void } } } })[] } };
        press = toggles.props.children.find((c) => !!c)!.props.children.props.onClick;
        return null;
      };
      renderToStaticMarkup(createElement(Probe));
      press();
    };
    const before = Object.getOwnPropertyDescriptor(globalThis, "location");
    const location = { hash: "" };
    Object.defineProperty(globalThis, "location", { value: location, configurable: true });
    try {
      click({ ...on, on: false, ready: false });
      click(on);
      expect(location.hash).toBe("");
      click({ ...on, ready: false });
      expect(location.hash).toBe(VOICE_KEY_HREF);
      expect(calls).toEqual(["on", "off"]);
    } finally {
      if (before) Object.defineProperty(globalThis, "location", before);
      else Reflect.deleteProperty(globalThis, "location");
    }
  });

  test("the message box has them next to the microphone", () => {
    const html = renderToStaticMarkup(createElement(VoiceButton, { managerId: "m1", canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: noop }));
    expect(html.indexOf('aria-label="Conversation"')).toBeGreaterThan(html.indexOf('aria-label="Talk"'));
  });
});

describe("the first press says what is missing", () => {
  const boxes: Root[] = [];
  const realFetch = globalThis.fetch;
  let restore = () => {};
  let host: RepliesState;
  let ready = false;
  let frames: (ev: unknown) => void = noop;
  let listen: { mockRestore: () => void };
  const settle = async () => { await Bun.sleep(60); flushSync(noop); };

  beforeAll(() => {
    restore = installTinyDom();
    const real = ManagersSocket.prototype.on;
    listen = spyOn(ManagersSocket.prototype, "on").mockImplementation(function (this: ManagersSocket, event, cb) {
      if ((event as string) === "voiceMode") frames = cb as (ev: unknown) => void;
      return real.call(this, event, cb);
    });
  });
  beforeEach(() => {
    resetSession();
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      if (!String(url).includes("/voice/replies")) return Response.json({ error: "not found" }, { status: 404 });
      if (init?.method === "PUT") host = { ...host, ready, web: { m1: { on: (JSON.parse(String(init.body)) as { on: boolean }).on, at: 2, by: "owner" } } };
      return Response.json({ state: host });
    }) as unknown as typeof fetch;
  });
  afterEach(() => flushSync(() => { for (const r of boxes.splice(0)) r.unmount(); }));
  afterAll(async () => { await Bun.sleep(20); listen.mockRestore(); globalThis.fetch = realFetch; resetSession(); closeManagersSocket(); restore(); });

  /** The box as the page opens: replies `on`, voice working or not. */
  async function open(on: boolean, works: boolean) {
    ready = works;
    host = { web: { m1: { on, at: 1, by: "owner" } }, ready: works, why: null };
    const box = tinyBox();
    const root = createRoot(box);
    boxes.push(root);
    flushSync(() => root.render(createElement(VoiceButton, { managerId: "m1", canConverse: false, canSwitch: true, working: false, send: () => undefined, onText: noop })));
    await settle();
    return box;
  }
  interface Node { childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null }
  const notes = (n: Node): string[] => n.getAttribute?.("role") === "status" ? [n.textContent] : n.childNodes.flatMap(notes);
  const hrefs = (n: Node): unknown[] => [
    ...Object.entries(n).filter(([k]) => k.startsWith("__reactProps$")).map(([, p]) => (p as { href?: string }).href).filter(Boolean),
    ...n.childNodes.flatMap(hrefs),
  ];
  const note = (box: HTMLElement) => notes(box as unknown as Node);
  const pressSpeaker = async (box: HTMLElement) => { press(box, "Voice replies: off"); await settle(); };
  const SAID = "Voice doesn't work on this computer yet. See why";

  test("off and not set up: the press raises the note with its link; closed, it stays closed", async () => {
    const box = await open(false, false);
    expect(note(box)).toEqual([]);
    await pressSpeaker(box);
    expect(note(box)).toEqual([SAID]);
    expect(hrefs(box as unknown as Node)).toContain(VOICE_KEY_HREF);
    press(box, "Dismiss");
    await settle();
    expect(note(box)).toEqual([]);
    frames(frame({ ready: false }));
    await settle();
    expect(note(box)).toEqual([]);
  });

  test("off and set up: the press raises no note", async () => {
    const box = await open(false, true);
    await pressSpeaker(box);
    expect(note(box)).toEqual([]);
  });

  test("T-2782 cases 1, 6, 7: the host's frame lights the speaker for the ear; his press mutes the ear, the next has it read again", async () => {
    const g = globalThis as Record<string, unknown>, saved = g.localStorage, store = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    try {
      const box = await open(false, true);
      start("m1");
      await settle();
      frames(frame({ on: true }));
      await settle();
      expect(earReads("m1")).toBe(true);
      press(box, "Voice replies: on, answers are read aloud");
      await settle();
      expect([earMuted(), host.web.m1!.on]).toEqual([true, false]);
      await pressSpeaker(box);
      expect([earMuted(), earReads("m1"), host.web.m1!.on]).toEqual([false, true, true]);
    } finally {
      resetReads();
      g.localStorage = saved;
    }
  });

  test("a page that opens with replies on and not set up has no note", async () => {
    expect(note(await open(true, false))).toEqual([]);
  });

  test("the note leaves once voice works or replies go off, and does not come back", async () => {
    for (const change of [{ ready: true }, { on: false, ready: false }]) {
      const box = await open(false, false);
      await pressSpeaker(box);
      expect(note(box)).toEqual([SAID]);
      frames(frame(change));
      await settle();
      expect(note(box)).toEqual([]);
      frames(frame({ ready: false }));
      await settle();
      expect(note(box)).toEqual([]);
    }
  });
});

describe("the speaker's room while its state is read", () => {
  const roots: Root[] = [];
  const realFetch = globalThis.fetch;
  let restore = () => {};
  let answer: (res: Response) => void = noop;
  let frames: (ev: unknown) => void = noop;
  let listen: { mockRestore: () => void };
  const settle = async () => { await Bun.sleep(10); flushSync(noop); };

  beforeAll(() => {
    restore = installTinyDom();
    const real = ManagersSocket.prototype.on;
    listen = spyOn(ManagersSocket.prototype, "on").mockImplementation(function (this: ManagersSocket, event, cb) {
      if ((event as string) === "voiceMode") frames = cb as (ev: unknown) => void;
      return real.call(this, event, cb);
    });
  });
  beforeEach(() => {
    resetSession();
    // The state is answered only when the test says so.
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      if (!String(url).includes("/voice/replies")) return Response.json({ error: "not found" }, { status: 404 });
      return new Promise<Response>((resolve) => { answer = resolve; });
    }) as unknown as typeof fetch;
  });
  afterEach(() => flushSync(() => { for (const r of roots.splice(0)) r.unmount(); }));
  afterAll(async () => { await Bun.sleep(20); listen.mockRestore(); globalThis.fetch = realFetch; resetSession(); closeManagersSocket(); restore(); });

  const element = (o: { managerId?: string; canSwitch?: boolean } = {}) =>
    createElement(VoiceButton, { managerId: "m1", canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: noop, ...o });
  /** The empty boxes: hidden from screen readers and from the eye, and not buttons. */
  const rooms = (html: string) => (html.match(/<span\b[^>]*>/gi) ?? []).filter((t) => t.includes('aria-hidden="true"') && /class="[^"]*(?<![\w-])invisible(?![\w-])/.test(t));
  /** What stands after the conversation button, in order: the empty box or the speaker. */
  const after = (html: string) => html.slice(html.indexOf('aria-label="Conversation"'));
  async function open() {
    const box = tinyBox();
    const root = createRoot(box);
    roots.push(root);
    flushSync(() => root.render(element()));
    await settle();
    return { box, root };
  }

  test("as the page opens an empty box of the button's size stands after Conversation: no button, not focusable", () => {
    const html = renderToStaticMarkup(element());
    const [room, ...more] = rooms(after(html));
    expect(more).toEqual([]);
    expect(room).toContain("h-8 min-w-8");
    expect(room).toContain("max-sm:h-11 max-sm:min-w-11");
    expect(room).not.toContain("tabindex");
    expect(html).not.toContain('aria-label="Voice replies');
  });

  test("on a phone, where the speaker is hidden, the box takes no room", () => {
    expect(rooms(renderToStaticMarkup(element()))[0]).toMatch(/(?<![\w-])max-sm:hidden/);
  });

  test("replies that can't be switched here, or no manager, have no box and no button", () => {
    expect(rooms(renderToStaticMarkup(element()))).toHaveLength(1);
    for (const o of [{ canSwitch: false }, { managerId: undefined }]) {
      const html = renderToStaticMarkup(element(o));
      expect(rooms(html)).toEqual([]);
      expect(html).not.toContain('aria-label="Voice replies');
    }
  });

  test("the state arrives: the button takes the box's place", async () => {
    const { box } = await open();
    expect(rooms(after(markupOf(box)))).toHaveLength(1);
    answer(Response.json({ state: { web: {}, ready: true, why: null } }));
    await settle();
    expect(rooms(markupOf(box))).toEqual([]);
    expect(after(markupOf(box))).toContain('aria-label="Voice replies: off"');
  });

  test("another chat: the box holds the room again until its state is read", async () => {
    const { box, root } = await open();
    answer(Response.json({ state: null }));
    await settle();
    flushSync(() => root.render(element({ managerId: "m2" })));
    await settle();
    expect(rooms(markupOf(box))).toHaveLength(1);
  });

  test("a read that fails, or a host that can't do it, leaves no gap; a later frame brings the button", async () => {
    for (const res of [new Response("broken", { status: 500 }), Response.json({ state: null })]) {
      const warn = spyOn(console, "warn").mockImplementation(noop);
      try {
        const { box } = await open();
        expect(rooms(markupOf(box))).toHaveLength(1);
        answer(res);
        await settle();
        expect(rooms(markupOf(box))).toEqual([]);
        expect(markupOf(box)).not.toContain('aria-label="Voice replies');
        expect(warn.mock.calls.filter(([m]) => String(m).startsWith("voice replies:"))).toHaveLength(res.ok ? 0 : 1);
        frames(frame({ on: false }));
        await settle();
        expect(markupOf(box)).toContain('aria-label="Voice replies: off"');
      } finally { warn.mockRestore(); }
    }
  });
});

describe("voice replies state", () => {
  test("viewOf reads this manager's switch and the key state from the host", () => {
    const s: RepliesState = { web: { m1: { on: true, at: 1, by: "owner" }, m2: { on: false, at: 1, by: "owner" } }, ready: false, why: "no key" };
    expect(viewOf(s, "m1")).toEqual({ on: true, ready: false, why: "no key", idle: false });
    expect(viewOf(s, "m2").on).toBe(false);
    expect(viewOf(s, "m3").on).toBe(false);
  });

  test("frames for this web conversation apply; others are ignored", () => {
    expect(applyFrame(null, frame({}), "m1")).toEqual({ on: true, ready: true, why: null, idle: false });
    expect(applyFrame(on, frame({ managerId: "m2", on: false }), "m1")).toBe(on);
    expect(applyFrame(on, frame({ scope: "telegram", managerId: null, on: false }), "m1")).toBe(on);
    expect(applyFrame(on, { type: "voice", id: "x" }, "m1")).toBe(on);
    expect(applyFrame(on, frame({ on: false }), "m1")).toMatchObject({ on: false, idle: false });
  });

  test("an off frame with reason idle sets the quiet-stretch note; turning on again clears it", () => {
    const idle = applyFrame(on, frame({ on: false, reason: "idle" }), "m1");
    expect(idle).toMatchObject({ on: false, idle: true });
    expect(applyFrame(idle, frame({ on: true }), "m1")).toMatchObject({ on: true, idle: false });
  });

  test("a frame without a key marks it not ready", () => {
    expect(applyFrame(on, frame({ ready: false }), "m1")).toMatchObject({ on: true, ready: false });
  });
});

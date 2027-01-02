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
import { REPLIES_SAY, resetRepliesReader, VOICE_KEY_HREF, type RepliesState, type RepliesView } from "../src/web/lib/voice.replies.ts";
import { REPLIES_KEY } from "../src/web/lib/voice.replies.store.ts";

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
    resetRepliesReader();
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      if (!String(url).includes("/voice/replies")) return Response.json({ error: "not found" }, { status: 404 });
      if (init?.method === "PUT") host = { ...host, ready, web: { m1: { on: (JSON.parse(String(init.body)) as { on: boolean }).on, at: 2, by: "owner" } } };
      return Response.json({ state: host });
    }) as unknown as typeof fetch;
  });
  afterEach(() => flushSync(() => { for (const r of boxes.splice(0)) r.unmount(); }));
  afterAll(async () => { await Bun.sleep(20); listen.mockRestore(); globalThis.fetch = realFetch; resetSession(); resetRepliesReader(); closeManagersSocket(); restore(); });

  /** The box as the page opens: replies `on`, voice working or not. */
  async function open(on: boolean, works: boolean) {
    resetRepliesReader();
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

describe("the speaker is there at once (T-2798)", () => {
  const OFF = 'aria-label="Voice replies: off"', ON = 'aria-label="Voice replies: on, answers are read aloud"';
  const g = globalThis as Record<string, unknown>;
  const saved = { fetch: globalThis.fetch, localStorage: g.localStorage };
  const roots: Root[] = [];
  let restore = () => {};
  /** Requests waiting for the test to answer them. */
  let held: { method: string; answer: (res: Response) => void }[] = [];
  let kept: Map<string, string>;
  const settle = async () => { await Bun.sleep(10); flushSync(noop); };
  const state = (...onIds: string[]) => Response.json({ state: { web: Object.fromEntries(onIds.map((id) => [id, { on: true, at: 1, by: "owner" }])), ready: true, why: null } });
  const answer = async (method: "GET" | "PUT", res: Response) => { held.splice(held.findIndex((h) => h.method === method), 1)[0]!.answer(res); await settle(); };

  beforeAll(() => { restore = installTinyDom(); });
  beforeEach(() => {
    resetSession();
    resetRepliesReader();
    held = [];
    kept = new Map();
    g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      if (!String(url).includes("/voice/replies")) return Response.json({ error: "not found" }, { status: 404 });
      return new Promise<Response>((resolve) => { held.push({ method: init?.method ?? "GET", answer: resolve }); });
    }) as unknown as typeof fetch;
  });
  afterEach(async () => {
    flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
    while (held.length) await answer(held[0]!.method as "GET" | "PUT", state()); // a held switch would keep the next test's in line
  });
  afterAll(async () => { await Bun.sleep(20); globalThis.fetch = saved.fetch; g.localStorage = saved.localStorage; resetSession(); resetRepliesReader(); closeManagersSocket(); restore(); });

  const element = (o: { managerId?: string; canSwitch?: boolean } = {}) =>
    createElement(VoiceButton, { managerId: "m1", canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: noop, ...o });
  async function open() {
    const box = tinyBox();
    const root = createRoot(box);
    roots.push(root);
    flushSync(() => root.render(element()));
    await settle();
    return { box, root };
  }

  test("case 1: nothing remembered, no answer yet: the button is there, off and busy, and no invisible box", () => {
    const html = renderToStaticMarkup(element());
    expect(html).toContain(OFF);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toMatch(/<span aria-hidden="true" class="[^"]*invisible/); // the box that held its room
  });

  test("case 2: remembered as on: on in the very first markup", () => {
    kept.set(REPLIES_KEY, JSON.stringify({ on: ["m1"], ready: true }));
    expect(renderToStaticMarkup(element())).toContain(ON);
  });

  test("case 3: the answer arrives: the right state, no longer busy", async () => {
    const { box } = await open();
    await answer("GET", state("m1"));
    expect(markupOf(box)).toContain(ON);
    expect(markupOf(box)).not.toContain("aria-busy");
  });

  test("case 4: another chat is right in the same paint, before its read is answered", async () => {
    const { box, root } = await open();
    await answer("GET", state("m2"));
    expect(markupOf(box)).toContain(OFF);
    flushSync(() => root.render(element({ managerId: "m2" })));
    expect(markupOf(box)).toContain(ON);
    await settle();
    expect(markupOf(box)).toContain(ON);
  });

  test("case 9: a press that fails shows the host's word again and says so, until closed or the chat changes", async () => {
    const warn = spyOn(console, "warn").mockImplementation(noop);
    try {
      const { box, root } = await open();
      await answer("GET", state());
      const fail = async () => {
        press(box, "Voice replies: off");
        await settle();
        expect(markupOf(box)).toContain(ON);
        await answer("PUT", Response.json({ error: "busy" }, { status: 500 }));
        expect(markupOf(box)).toContain(OFF);
        expect(markupOf(box)).toContain(REPLIES_SAY("en").failed);
      };
      await fail();
      press(box, "Dismiss");
      await settle();
      expect(markupOf(box)).not.toContain(REPLIES_SAY("en").failed);
      await fail();
      for (const managerId of ["m2", "m1"]) {
        flushSync(() => root.render(element({ managerId })));
        expect(markupOf(box)).not.toContain(REPLIES_SAY("en").failed);
        await settle();
      }
    } finally { warn.mockRestore(); }
  });

  test("case 12: no manager, or replies can't be switched here: no button and no request", async () => {
    for (const o of [{ canSwitch: false }, { managerId: undefined }]) {
      const root = createRoot(tinyBox());
      roots.push(root);
      flushSync(() => root.render(element(o)));
      await settle();
      expect(renderToStaticMarkup(element(o))).not.toContain('aria-label="Voice replies');
    }
    expect(held).toEqual([]);
  });

  test("case 13: storage that throws or holds rubbish works as with nothing remembered", () => {
    kept.set(REPLIES_KEY, "{broken");
    expect(renderToStaticMarkup(element())).toContain(OFF);
    resetRepliesReader();
    g.localStorage = { getItem: () => { throw new Error("blocked"); } };
    expect(renderToStaticMarkup(element())).toContain(OFF);
  });
});

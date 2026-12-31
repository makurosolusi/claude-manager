import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { LinkBody } from "../src/chats/chats.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ChatsConnect, type ChatsConnectProps } from "../src/web/components/chats.connect.tsx";
import { qrPath } from "../src/web/components/telegram.qr.tsx";
import { SAY } from "../src/web/lib/chats.connect.say.ts";
import { clockAt } from "../src/web/lib/workspace.dock.read.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const HASH = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const PAGE = `Your Telegram Core API\nApp configuration\nApp api_id:\n1234567\nApp api_hash:\n${HASH}\nApp title: claude-manager\nAvailable MTProto servers\n149.154.167.40:443\nProduction configuration ${OTHER}`;
const URL_1 = "tg://login?token=AAAAsecretFIRST";
const URL_2 = "tg://login?token=BBBBsecretSECOND-and-a-good-deal-longer-than-the-first-one";

type Node = { nodeName: string; childNodes: Node[]; value?: string } & Record<string, unknown>;
type Handler = (e: unknown) => void;
interface Handlers { onPaste: Handler; onChange: Handler; onSubmit: Handler; readOnly?: boolean; autoComplete?: string }

let restore = () => {};
let focused: Node | null = null;
let root: Root | null = null;
beforeAll(() => {
  restore = installTinyDom();
  (Object.getPrototypeOf(tinyBox()) as { focus?: () => void }).focus = function (this: Node) { focused = this; };
});
afterEach(() => {
  if (root) flushSync(() => root!.unmount());
  root = null;
  focused = null;
  setCurrentLang("en");
});
afterAll(async () => {
  delete (Object.getPrototypeOf(tinyBox()) as { focus?: () => void }).focus;
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  restore();
});

const unlinked = { step: "unlinked", app: false, ended: false } as const;
const password = (o: { hint?: string | null; wrong?: boolean; busy?: boolean } = {}) => ({ step: "password" as const, hint: null, wrong: false, busy: false, ...o });
const settle = () => Bun.sleep(15);

function draw(state: ChatsConnectProps["state"], over: Partial<ChatsConnectProps> = {}) {
  const calls = { link: [] as LinkBody[], password: [] as string[], cancel: 0 };
  const props: ChatsConnectProps = {
    state,
    onLink: async (body) => { calls.link.push(body); },
    onPassword: async (p) => { calls.password.push(p); },
    onCancel: async () => { calls.cancel++; },
    ...over,
  };
  const box = tinyBox();
  root = createRoot(box);
  const render = (next: ChatsConnectProps["state"]) => flushSync(() => root!.render(createElement(ChatsConnect, { ...props, state: next })));
  render(state);
  const all = (name: string): Node[] => {
    const out: Node[] = [];
    const walk = (n: Node) => { if (n.nodeName === name) out.push(n); n.childNodes.forEach(walk); };
    walk(box as unknown as Node);
    return out;
  };
  const one = (name: string) => all(name)[0]!;
  const on = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as Handlers;
  const click = (text: string) => flushSync(() => press(box, text));
  const paste = async (text: string) => {
    const field = one("TEXTAREA");
    flushSync(() => on(field).onPaste!({ preventDefault() {}, currentTarget: field, clipboardData: { getData: () => text } }));
    await settle();
  };
  const html = () => markupOf(box);
  /** What the live region says. */
  const said = () => (all("P").find((p) => (p as unknown as { getAttribute(k: string): string | null }).getAttribute("aria-live")) as unknown as { textContent: string }).textContent;
  const text = () => (box as unknown as { textContent: string }).textContent;
  return { calls, render, all, one, on, click, paste, html, said, text };
}

/** To step 1, as he gets there. */
function stepOne(over: Partial<ChatsConnectProps> = {}) {
  const d = draw(unlinked, over);
  d.click("Connect");
  return d;
}

describe("the quiet row", () => {
  test("one row; Connect opens step 1 in place with focus on the page's button; Cancel closes it without a call", () => {
    const d = draw(unlinked);
    expect(d.text()).toBe("Read and answer Telegram hereConnect");
    expect(d.html()).toContain('data-drive="private"');
    expect(focused).toBeNull();
    d.click("Connect");
    expect(d.said()).toBe("Register claude-manager with Telegram. Only once, about 2 minutes.");
    expect(d.all("OL").map((ol) => ol.childNodes.length)).toEqual([3]); // sign in, fill in, paste: each a numbered step
    expect(focused!.nodeName).toBe("A");
    expect(d.html()).toContain('href="https://my.telegram.org/apps"');
    expect(d.html()).toContain('rel="noopener noreferrer"');
    expect(d.text()).toContain("claude-manager");
    expect(d.text()).toMatch(/Short namecm[a-z0-9]{8}Platform/);
    expect(d.text()).toContain("The page only says ERROR?");
    d.click("Cancel");
    expect(d.text()).toBe("Read and answer Telegram hereConnect");
    expect(focused!.nodeName).toBe("BUTTON");
    expect(d.calls).toEqual({ link: [], password: [], cancel: 0 });
  });
  test("a stored registration asks for the QR code at once; a sign-out says so", async () => {
    const d = draw({ step: "unlinked", app: true, ended: true });
    expect(d.text()).toContain("signed out from your phone");
    d.click("Connect again");
    await settle();
    expect(d.calls.link).toEqual([{}]);
  });
});

describe("pasting the page", () => {
  test("a full page calls once with the right numbers and leaves nothing behind", async () => {
    const d = stepOne();
    await d.paste(PAGE);
    expect(d.calls.link).toEqual([{ id: 1234567, hash: HASH }]);
    expect(d.one("TEXTAREA").value).toBe("");
    expect(d.html()).not.toContain(HASH);
    expect(d.html()).not.toContain("1234567");
  });
  test("a hash shown as dots is asked for alone", async () => {
    const d = stepOne();
    await d.paste(PAGE.replace(HASH, "••••••••"));
    expect(d.calls.link).toEqual([]);
    expect(d.said()).toBe(SAY().hashOnly);
    expect(d.html()).not.toContain("1234567");
    await d.paste(HASH);
    expect(d.calls.link).toEqual([{ id: 1234567, hash: HASH }]);
  });
  test("only words, or nothing: one plain sentence and no call", async () => {
    for (const text of ["hello there", ""]) {
      const d = stepOne();
      await d.paste(text);
      expect(d.said()).toBe(SAY().what);
      expect(d.calls.link).toEqual([]);
      flushSync(() => root!.unmount());
      root = null;
    }
  });
  test("typed letter by letter, only a complete pair counts", async () => {
    const d = stepOne();
    const field = d.one("TEXTAREA");
    const full = `1234567\n${HASH}`;
    for (let i = 1; i <= full.length; i++) {
      field.value = full.slice(0, i);
      flushSync(() => d.on(field).onChange!({ currentTarget: field }));
      if (i < full.length) expect(field.value).toBe(full.slice(0, i));
    }
    await settle();
    expect(d.calls.link).toEqual([{ id: 1234567, hash: HASH }]);
    expect(field.value).toBe("");
  });
  test("the same page twice quickly is one call", async () => {
    const calls: LinkBody[] = [];
    const d = stepOne({ onLink: (b) => { calls.push(b); return Bun.sleep(30); } });
    void d.paste(PAGE);
    await d.paste(PAGE);
    expect(calls).toHaveLength(1);
    await Bun.sleep(30);
  });
  test("a refusal says the server's sentence and the field works again", async () => {
    let tries = 0;
    const d = stepOne({ onLink: async () => { if (!tries++) throw new FilesError("POST", "/api/chats/link", 500, "the vault is locked"); } });
    await d.paste(PAGE);
    expect(d.said()).toBe("Couldn't connect Telegram. The vault is locked. Try again.");
    expect(d.on(d.one("TEXTAREA")).readOnly).toBe(false);
    await d.paste(PAGE);
    expect(tries).toBe(2);
    expect(d.text()).not.toContain("vault is locked");
  });
  test("refused while an agent's browser is open: said in the page's own words", async () => {
    const d = stepOne({ onLink: async () => { throw new FilesError("POST", "/api/chats/link", 409, "The agent's browser b-1 has this dashboard open", "agent"); } });
    await d.paste(PAGE);
    expect(d.said()).toBe("Couldn't connect Telegram. An agent's browser is open: close it or take it over first. Try again.");
  });
});

describe("the code", () => {
  test("a skeleton, then the drawn code; a new address changes the picture only, and is never written", () => {
    const d = draw(unlinked);
    d.render({ step: "start" });
    expect(d.all("SVG")).toHaveLength(0);
    expect(d.html()).toContain("size-52");
    expect(focused!.nodeName).toBe("H3");
    const at = focused;
    focused = null;
    d.render({ step: "scan", url: URL_1, until: 0 });
    const first = d.html();
    expect(first).toContain('role="img"');
    expect(first).toContain(qrPath(URL_1).d);
    expect(d.said()).toBe("Last step. Scan this code with your phone");
    d.render({ step: "scan", url: URL_2, until: 0 });
    expect(d.html()).toContain(qrPath(URL_2).d);
    expect(d.html()).not.toContain(qrPath(URL_1).d);
    expect(d.said()).toBe("Last step. Scan this code with your phone");
    expect([at!.nodeName, focused]).toEqual(["H3", null]);
    for (const html of [first, d.html()]) expect(html).not.toMatch(/tg:\/\/|secret|token/);
  });
  test("a sign-in that ran out goes back to the row, not to the numbers he already gave", async () => {
    const d = stepOne();
    await d.paste(PAGE);
    d.render({ step: "scan", url: URL_1, until: 0 });
    d.render({ step: "unlinked", app: true, ended: false });
    expect(d.text()).toBe("Read and answer Telegram hereConnect");
  });
  test("Cancel ends the sign-in and leaves the row", async () => {
    const d = draw({ step: "scan", url: URL_1, until: 0 });
    d.click("Cancel");
    await settle();
    expect(d.calls.cancel).toBe(1);
    d.render({ step: "unlinked", app: true, ended: false });
    expect(d.text()).toBe("Read and answer Telegram hereConnect");
  });
});

describe("the two-step password", () => {
  const send = async (d: ReturnType<typeof draw>, value: string) => {
    const field = d.one("INPUT");
    field.value = value;
    flushSync(() => d.on(d.one("FORM")).onSubmit!({ preventDefault() {} }));
    await settle();
    return field;
  };
  test("the form sends it once and empties the field; an empty one sends nothing", async () => {
    const d = draw(password());
    expect(d.on(d.one("INPUT")).autoComplete).toBe("current-password");
    await send(d, "");
    expect(d.calls.password).toEqual([]);
    const field = await send(d, "hunter2");
    expect(d.calls.password).toEqual(["hunter2"]);
    expect(field.value).toBe("");
    expect(d.html()).not.toContain("hunter2");
  });
  test("wrong: says so, empties the field and focuses it", async () => {
    const d = draw(password());
    d.render(password({ busy: true }));
    expect(d.on(d.one("INPUT")).readOnly).toBe(true);
    expect(d.html()).toContain("aria-busy");
    d.one("INPUT").value = "nope";
    d.render(password({ wrong: true }));
    await settle();
    expect(d.said()).toBe(SAY().wrong);
    expect(d.one("INPUT").value).toBe("");
    expect(focused).toBe(d.one("INPUT"));
  });
  test("a long hint and Indonesian words wrap, nothing is cut", () => {
    setCurrentLang("id");
    const hint = "x".repeat(400);
    const d = draw(password({ hint }));
    expect(d.text()).toContain(hint);
    expect(d.text()).toContain("Kata kunci Telegram Anda");
    expect(d.html()).toContain("[overflow-wrap:anywhere]");
    expect(d.html()).not.toContain("truncate");
  });
});

describe("trouble", () => {
  const trouble = (why: "offline" | "wait" | "app" | "vault" | "failed", until: number | null = null) => ({ step: "trouble" as const, why, until, linked: false });
  test("offline and wait say it; the only button is the way out", async () => {
    const at = new Date(2027, 0, 1, 14, 5).getTime();
    const d = draw(trouble("offline"));
    expect(d.said()).toBe(SAY().offline);
    expect(d.all("BUTTON")).toHaveLength(1);
    d.render(trouble("wait", at));
    expect(d.said()).toBe(`Telegram asks to wait until ${clockAt(at)}.`);
    d.render(trouble("wait"));
    expect(d.said()).toBe(SAY().waitSome);
    d.click("Cancel");
    await settle();
    expect(d.calls.cancel).toBe(1);
  });
  test("vault and failed: a Try again button", async () => {
    for (const why of ["vault", "failed"] as const) {
      const d = draw(trouble(why));
      expect(d.said()).toBe(SAY()[why]);
      d.click("Try again");
      await settle();
      expect(d.calls.link).toEqual([{}]);
      flushSync(() => root!.unmount());
      root = null;
    }
  });
  test("refused numbers: back to step 1", () => {
    const d = draw(trouble("app"));
    expect(d.said()).toStartWith(SAY().refused);
    expect(d.all("TEXTAREA")).toHaveLength(1);
    d.click("Cancel");
    expect(d.all("TEXTAREA")).toHaveLength(0);
    expect(d.calls.cancel).toBe(0);
  });
});

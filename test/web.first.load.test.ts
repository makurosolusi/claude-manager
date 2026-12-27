// The inline script of index.html (T-2047): the page's own script or style sheet did not arrive on the first load.
import { expect, test } from "bun:test";

const html = await Bun.file(new URL("../src/web/index.html", import.meta.url)).text();
const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).find((s) => s.includes("cm.first.reloads"))!;
const KEY = "cm.first.reloads";

// test-only fakes: the few things of a browser the script touches; timers run when the test says.
class El {
  childNodes: El[] = [];
  style = { cssText: "" };
  onclick?: () => void;
  private text = "";
  constructor(readonly tagName = "DIV") {}
  get textContent(): string { return this.text + this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v: string) { this.text = v; this.childNodes = []; }
  appendChild(c: El): void { this.childNodes.push(c); }
  setAttribute(): void {}
}

function load({ lang = {} as Record<string, string>, session = new Map<string, string>(), server = () => true as boolean, blocked = false } = {}) {
  const root = new El();
  const on: Record<string, (e?: unknown) => void> = {};
  const timers: (() => void)[] = [];
  const seen = { reloads: 0, asked: [] as { url: string; cache?: string }[] };
  const listen = (type: string, fn: (e?: unknown) => void) => { on[type] = fn; };
  const sessionStorage = {
    getItem: (k: string) => { if (blocked) throw new Error("blocked"); return session.get(k) ?? null; },
    setItem: (k: string, v: string) => void session.set(k, v),
    removeItem: (k: string) => void session.delete(k),
  };
  const document = { readyState: "complete", documentElement: { dataset: {} }, getElementById: () => root, createElement: (n: string) => new El(n.toUpperCase()), addEventListener: listen };
  const fetch = async (url: string, init: { cache?: string }) => {
    seen.asked.push({ url, cache: init.cache });
    if (!server()) throw new Error("connection refused");
    return { ok: true };
  };
  new Function("window", "document", "localStorage", "sessionStorage", "location", "fetch", "setTimeout", code)(
    { addEventListener: listen }, document, { getItem: (k: string) => lang[k] ?? null }, sessionStorage,
    { reload: () => { seen.reloads++; } }, fetch, (fn: () => void) => void timers.push(fn),
  );
  const fail = (target: object = { tagName: "SCRIPT", type: "module" }) => on.error!({ target });
  const tick = async () => { timers.shift()?.(); await Bun.sleep(0); };
  return { root, seen, session, timers, fail, tick, loaded: () => on.load!() };
}

test("the script stands before the page's own style sheet and script", () => {
  expect(html.indexOf(KEY)).toBeLessThan(html.indexOf('href="./index.css"'));
});

test("the script fails: it says so, asks until \"/\" answers, then reloads once", async () => {
  let up = false;
  const page = load({ server: () => up });
  page.fail();
  page.fail({ tagName: "LINK", rel: "stylesheet" });
  expect(page.root.textContent).toBe("Reconnecting…");
  expect(page.timers.length).toBe(1);
  await page.tick();
  expect(page.seen.reloads).toBe(0);
  up = true;
  await page.tick();
  expect(page.seen.asked).toEqual([{ url: "/", cache: "no-store" }, { url: "/", cache: "no-store" }]);
  expect(page.seen.reloads).toBe(1);
  expect(page.session.get(KEY)).toBe("1");
  expect(page.timers.length).toBe(0);
});

test("five reloads in a row, then it stops with a Reload button that starts a new count", async () => {
  const session = new Map<string, string>();
  for (let i = 0; i < 5; i++) {
    const page = load({ session });
    page.fail();
    await page.tick();
    expect(page.seen.reloads).toBe(1);
  }
  const last = load({ session, lang: { "cm-lang": "id" } });
  last.fail();
  expect(last.root.textContent).toBe("Halaman ini tidak termuat.Muat ulang");
  expect(last.timers.length).toBe(0);
  last.root.childNodes[0]!.childNodes[0]!.onclick!();
  expect(last.seen.reloads).toBe(1);
  expect(session.has(KEY)).toBe(false);
});

test("the preview language wins over the server's", () => {
  const id = load({ lang: { "cm-lang-preview": "id", "cm-lang": "en" } });
  id.fail();
  expect(id.root.textContent).toBe("Menyambung lagi…");
  const en = load({ lang: { "cm-lang-preview": "en", "cm-lang": "id" } });
  en.fail();
  expect(en.root.textContent).toBe("Reconnecting…");
});

test("storage blocked: no automatic reload, the button instead", () => {
  const page = load({ blocked: true });
  page.fail();
  expect(page.root.textContent).toBe("This page did not load.Reload");
  expect(page.timers.length).toBe(0);
});

test("after the app has drawn, and for an image or a classic script, it does nothing", () => {
  const page = load();
  page.fail({ tagName: "IMG" });
  page.fail({ tagName: "SCRIPT", type: "" });
  expect(page.root.textContent).toBe("");
  page.root.appendChild(new El());
  page.fail();
  expect(page.root.childNodes.length).toBe(1);
  expect(page.root.textContent).toBe("");
  expect(page.timers.length).toBe(0);
});

test("the count is forgotten once the app has drawn, also a little after load, not while the page stays blank", async () => {
  const page = load({ session: new Map([[KEY, "3"]]) });
  page.loaded();
  await page.tick();
  expect(page.session.get(KEY)).toBe("3");
  page.root.appendChild(new El());
  await page.tick();
  expect(page.session.has(KEY)).toBe(false);
  const blank = load({ session: new Map([[KEY, "3"]]) });
  blank.loaded();
  for (let i = 0; i < 30; i++) await blank.tick();
  expect(blank.timers.length).toBe(0);
  expect(blank.session.get(KEY)).toBe("3");
  const failed = load({ session: new Map([[KEY, "3"]]) });
  failed.fail();
  failed.loaded(); // its own message in #root is not the app
  expect(failed.session.get(KEY)).toBe("3");
});

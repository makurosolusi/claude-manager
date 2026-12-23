import { afterEach, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { currentLang, setCurrentLang } from "../src/lang/lang.ts";
import { LANG_KEY, LANG_PREVIEW_KEY, serverLang, startLang, useLang } from "../src/web/lib/lang.use.ts";

const real = { document: globalThis.document, localStorage: globalThis.localStorage };
const root = { lang: "en" };
let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  root.lang = "en";
  setCurrentLang("en");
  globalThis.document = { documentElement: root } as unknown as Document;
  globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as unknown as Storage;
});
afterEach(() => { Object.assign(globalThis, real); setCurrentLang("en"); });

const Shown = () => createElement("i", null, useLang());

test("the server's language is shown at once, in <html lang> too, and kept for the next first paint", () => {
  serverLang("id");
  expect([currentLang(), root.lang, store.get(LANG_KEY)]).toEqual(["id", "id", "id"]);
  expect(renderToStaticMarkup(createElement(Shown))).toBe("<i>id</i>");
  serverLang(undefined); // an older server says nothing
  expect(currentLang()).toBe("id");
  serverLang("en");
  expect([currentLang(), root.lang, store.get(LANG_KEY)]).toEqual(["en", "en", "en"]);
});

test("the first paint uses the remembered language only once Indonesian is switched on", () => {
  store.set(LANG_KEY, "id");
  startLang(false);
  expect([currentLang(), root.lang]).toEqual(["en", "en"]);
  startLang(true);
  expect([currentLang(), root.lang]).toEqual(["id", "id"]);
  setCurrentLang("en");
  startLang(); // as the page calls it
  expect([currentLang(), root.lang]).toEqual(["id", "id"]);
  store.set(LANG_KEY, "klingon");
  startLang(true);
  expect(currentLang()).toBe("en");
});

test("a preview wins over the server in this browser", () => {
  store.set(LANG_PREVIEW_KEY, "id");
  startLang(false);
  serverLang("en");
  expect([currentLang(), store.get(LANG_KEY)]).toEqual(["id", "en"]);
});

test("blocked storage still shows the server's language", () => {
  const blocked = () => { throw new Error("blocked"); };
  globalThis.localStorage = { getItem: blocked, setItem: blocked } as unknown as Storage;
  startLang(true);
  expect(currentLang()).toBe("en");
  serverLang("id");
  expect(currentLang()).toBe("id");
});

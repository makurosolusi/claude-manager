// Jumping to what waits on him: the chat's live card repeats a request's words, and is not where the question was asked.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { jumpToNeed } from "../src/web/lib/needs.jump.ts";

const NAMES = ["document", "location", "matchMedia"] as const;
const before = NAMES.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

function line(own: string, card: string) {
  const shown: string[] = [];
  return {
    shown,
    textContent: own + card,
    querySelectorAll: () => (card ? [{ textContent: card }] : []),
    scrollIntoView: () => void shown.push("scrolled"),
    hasAttribute: () => true,
    focus: () => {},
    classList: { add: () => {}, remove: () => {} },
  };
}

const title = "Which colour should the button be?";
const asked = line(title, "");
const carded = line("Make me a button. ", `${title} Go to it`);

beforeAll(() => {
  set("document", { getElementById: () => null, querySelectorAll: () => [asked, carded] });
  set("location", { hash: "#/workspace?chat=m1" });
  set("matchMedia", () => ({ matches: true }));
});

afterAll(() => {
  NAMES.forEach((name, i) => {
    const own = before[i];
    if (own) Object.defineProperty(globalThis, name, own);
    else Reflect.deleteProperty(globalThis, name);
  });
});

test("the words inside a request's card are not the message that asked", () => {
  jumpToNeed({ keys: [], title, managerId: "m1" });
  expect(asked.shown).toEqual(["scrolled"]);
  expect(carded.shown).toEqual([]);
});

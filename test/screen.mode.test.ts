import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { screenMode, setScreenMode, useScreenMode } from "../src/web/lib/screen.mode.ts";

const on = { managerId: "sm1", app: "Calculator", mac: "Studio" };

test("set, told nothing, and off; per chat", () => {
  expect(screenMode("sm1")).toBeNull();
  setScreenMode("sm1", on);
  setScreenMode("sm1", undefined);
  expect(screenMode("sm1")).toEqual(on);
  expect(screenMode("sm2")).toBeNull();
  const Shown = () => createElement("p", null, useScreenMode("sm1")?.app);
  expect(renderToStaticMarkup(createElement(Shown))).toBe("<p>Calculator</p>");
  setScreenMode("sm1", null);
  expect(screenMode("sm1")).toBeNull();
});

test("a read sent before the last answer is dropped; a later one counts", () => {
  const asked = performance.now() - 1;
  setScreenMode("sm3", on);
  setScreenMode("sm3", null, asked);
  expect(screenMode("sm3")).toEqual(on);
  setScreenMode("sm3", null, performance.now() + 1);
  expect(screenMode("sm3")).toBeNull();
});

test("the same mode again keeps its object", () => {
  setScreenMode("sm4", on);
  const held = screenMode("sm4");
  setScreenMode("sm4", { ...on });
  expect(screenMode("sm4")).toBe(held);
});

import { afterEach, expect, test } from "bun:test";
import { setSystemTime } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NOW_TICK_MS, useNow } from "../src/web/lib/now.ts";

const Now = () => createElement("i", null, String(useNow(NOW_TICK_MS)));
const render = () => Number(renderToStaticMarkup(createElement(Now)).replace(/<\/?i>/g, ""));

afterEach(() => setSystemTime());

// Bun runs every test file in one process, so the shared clock may have been created minutes earlier by another file.
test("a server render with no subscribers reads the current time, not the time the clock was created", () => {
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  expect(render()).toBe(Date.parse("2026-01-01T00:00:00Z"));
  setSystemTime(new Date("2026-01-01T00:10:00Z"));
  expect(render()).toBe(Date.parse("2026-01-01T00:10:00Z"));
});

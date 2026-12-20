import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { faviconResponse } from "../src/server/favicon.ts";
import { Sidebar } from "../src/web/components/shell.sidebar.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// The nav badge's managers socket reads `location` when first created during render.
const g = globalThis as { location?: unknown };
const hadLocation = "location" in g;
beforeAll(() => { if (!hadLocation) g.location = { protocol: "http:", host: "127.0.0.1:5755", hostname: "127.0.0.1", port: "5755", hash: "" }; });
afterEach(closeManagersSocket);
afterAll(() => { if (!hadLocation) delete g.location; });

test("favicon is the manager bot face on a round background, not a plain square", async () => {
  const svg = await faviconResponse().text();
  expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(svg).toContain('data-bot="manager"');
  expect(svg).toContain("<circle");
  expect(svg).toContain("#7544cd");
  expect(svg).not.toContain("var(--bot-violet)");
});

test("sidebar brand mark is the manager bot labelled claude-manager", () => {
  const html = renderToStaticMarkup(
    createElement(Sidebar, { path: "/", range: "30d", rail: false, canToggle: false, onToggle: () => {}, meta: undefined, onSearch: () => {} }),
  );
  expect(html).toContain('data-bot="manager"');
  expect(html).toContain('aria-label="claude-manager"');
  expect(html).not.toContain("bg-brand");
});

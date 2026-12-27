import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { faviconResponse } from "../src/server/favicon.ts";
import { APP_ICON_SVG } from "../src/server/webapp.icon.ts";
import { iconSvg } from "../scripts/build.native.ts";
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

test("the logo stays the robot, byte for byte, while the manager's own face is a person", async () => {
  const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
  expect(sha(await faviconResponse().text())).toBe("c42ebb388c7ee1f5aa9e4cb3fa306e2008afd8984ccfaa5eb1a3c436414726ec");
  expect(sha(APP_ICON_SVG)).toBe("f45a028374232d98f88c10b03f561a3e3d540c517dc9f09f30a98060c657bbc5");
  expect(sha(iconSvg())).toBe("763de33677e226e41807fab8e5f7ecfbc79a0c2cf77f2d9e4700960a9d1787ce");
});

test("sidebar brand mark is the manager bot labelled claude-manager", () => {
  const html = renderToStaticMarkup(
    createElement(Sidebar, { path: "/", range: "30d", rail: false, canToggle: false, onToggle: () => {}, meta: undefined, onSearch: () => {} }),
  );
  expect(html).toContain('data-bot="manager" data-accessory="headset"');
  expect(html).toContain('aria-label="claude-manager"');
  expect(html).not.toContain("bg-brand");
});

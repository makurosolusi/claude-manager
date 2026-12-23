// T-1101, T-1169: the Video button's sites and menu. The panel: web.video.widget.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BreakMenu } from "../src/web/components/break.button.tsx";
import { SITES } from "../src/web/lib/break.site.ts";

describe("sites", () => {
  test("the sites are fixed addresses over https", () => {
    expect(Object.keys(SITES)).toEqual(["youtube", "tiktok", "instagram", "facebook"]);
    for (const s of Object.values(SITES)) expect(s.url).toStartWith("https://www.");
  });
});

describe("the menu", () => {
  test("has the four sites and nothing else, the picked one ticked", () => {
    const out = renderToStaticMarkup(createElement(BreakMenu, { site: "tiktok", onSite: () => {} }));
    expect([...(out.match(/role="menuitem[^"]*"/g) ?? [])]).toEqual(Array(4).fill('role="menuitemradio"'));
    for (const s of Object.values(SITES)) expect(out).toContain(s.name);
    expect(out.match(/aria-checked="true"/g)).toHaveLength(1);
  });
});

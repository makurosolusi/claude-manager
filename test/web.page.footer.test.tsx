import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageFooter } from "../src/web/app.tsx";
import { costNote } from "../src/web/components/cost.cell.tsx";
import { bindNote } from "../src/web/lib/app.bind.ts";

const realLocation = globalThis.location;
beforeAll(() => { globalThis.location = { hostname: "127.0.0.1", port: "5812" } as Location; });
afterAll(() => { globalThis.location = realLocation; });

const footer = (wide: boolean, cost: boolean) => renderToStaticMarkup(createElement(PageFooter, { wide, cost, className: "mt-auto" }));
const address = () => bindNote("127.0.0.1", "5812");

describe("page footer beside the status bar", () => {
  test("a wide window has no footer without a cost note", () => {
    expect(footer(true, false)).toBe("");
  });
  test("a wide window shows the cost note alone, with no border line", () => {
    const html = footer(true, true);
    expect(html).toContain(renderToStaticMarkup(createElement("span", null, costNote())));
    expect(html).not.toContain(address());
    expect(html).not.toContain("border-t");
  });
  test("a narrow window keeps the line and the address, with or without a cost note", () => {
    for (const cost of [true, false]) {
      const html = footer(false, cost);
      expect(html).toContain("border-t");
      expect(html).toContain(address());
      expect(html.includes("<span></span>")).toBe(!cost);
    }
  });
});

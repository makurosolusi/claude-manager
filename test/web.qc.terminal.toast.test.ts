import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Toast, TOASTER_REGION } from "../src/web/components/toaster.tsx";
import { PanelToast } from "../src/web/components/workspace.panel.ui.tsx";

// T-394 QC: the toasts of the terminal area ("kasuari suggests…", "Copied") sat over the suggestion chip's Run/Copy/x buttons, on the right.
// F23 (T-1053): every small notice is in one place. T-1662: that place is the bottom right (the top covered page headers); the
// suggestion chip is a bar at the top of its panel, so it stays clear.
describe("toast placement", () => {
  test("the one stack is at the bottom right, full width on phones", () => {
    expect(TOASTER_REGION).toContain("sm:items-end");
    expect(TOASTER_REGION).toContain("sm:left-auto");
    expect(TOASTER_REGION).toContain("inset-x-4");
  });
  test("only the notices take clicks, not the region around them", () => {
    expect(TOASTER_REGION).toContain("pointer-events-none");
    expect(renderToStaticMarkup(createElement(Toast, { tone: "info", onClose: () => undefined, children: "x" }))).toContain("pointer-events-auto");
  });
  test("the file panel's notice has no place of its own", () => {
    expect(renderToStaticMarkup(createElement(PanelToast, { text: "Saved", onClose: () => undefined }))).not.toContain("absolute");
  });
  test("no component asks for another place", async () => {
    const own: string[] = [];
    for await (const f of new Bun.Glob("src/web/**/*.tsx").scan(`${import.meta.dir}/..`)) if (/<Toast\b[^>]*\bplacement=/.test(await Bun.file(`${import.meta.dir}/../${f}`).text())) own.push(f);
    expect(own).toEqual([]);
  });
});

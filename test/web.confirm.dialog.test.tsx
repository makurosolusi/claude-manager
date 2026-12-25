import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmDialog } from "../src/web/components/confirm.dialog.tsx";

const html = (typed?: string) =>
  renderToStaticMarkup(<ConfirmDialog open title="Install shot?" body={<p>tall body</p>} confirmLabel="Install" typed={typed} onConfirm={() => {}} onCancel={() => {}} />);
const classOf = (markup: string, tag: string) => markup.match(new RegExp(`<${tag}[^>]*class="([^"]*)"`))?.[1] ?? "";

describe("ConfirmDialog keeps a tall body inside its solid panel", () => {
  test("the panel keeps its solid card background and never turns into a flex box (that would show it while closed)", () => {
    const c = classOf(html(), "dialog");
    expect(c).toContain("bg-card");
    expect(c).not.toMatch(/(^| )(flex|grid)( |$)/);
  });
  test("a wrapper is capped to the viewport so a tall body cannot spill out of the panel", () => {
    expect(html()).toMatch(/<dialog[^>]*><div class="flex max-h-\[calc\(100dvh-4\.5rem-2px\)\] flex-col">/);
  });
  test("only the body scrolls; the title and the buttons stay put", () => {
    const m = html("shot");
    expect(m).toMatch(/id="[^"]*-b" class="[^"]*overflow-y-auto/);
    expect(classOf(m, "h2")).toContain("shrink-0");
    expect(m).toContain("mt-5 flex shrink-0 flex-wrap justify-end");
  });
});

import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TokenSaverLine, tokenSaverWords, TokenSaverView } from "../src/web/components/workspace.dock.saver.tsx";

const view = (open: boolean) => renderToStaticMarkup(createElement(TokenSaverView, { saver: { day: "2026-12-23", cause: "rewritten" as const, times: 3 }, open, busy: false, problem: null, onWhy: () => {}, onUndo: () => {}, onClose: () => {} }));

test("one calm line with Undo and close, no money, no alert, for the owner only", () => {
  const out = view(false);
  expect(out).toContain("Token use was 3x the usual. Helpers use the cheaper model until midnight.");
  expect(out).toContain(">Undo</button>");
  expect(out).toContain('aria-label="Hide this line"');
  expect(out).toContain('title="Cause: whole chat read again after pauses."');
  expect(out).toContain('data-drive="owner"');
  expect(out).not.toContain("$");
  expect(out).not.toMatch(/role="(alert|status)"/);
  expect(out).not.toContain(">Cause:");
});

test("a tap on the line shows the cause", () => {
  expect(view(true)).toContain(">Cause: whole chat read again after pauses.</p>");
});

test("the words for each cause, and without a number of times", () => {
  expect((["context", "rewritten", "expensive", "helpers"] as const).map((cause) => tokenSaverWords({ day: "d", cause, times: 4 }).why)).toEqual([
    "Cause: long chats.", "Cause: whole chat read again after pauses.", "Cause: expensive model.", "Cause: many helpers.",
  ]);
  expect(tokenSaverWords({ day: "d", cause: "context", times: null }).text).toBe("Token use was unusually high. Helpers use the cheaper model until midnight.");
});

test("nothing known, nothing drawn", () => {
  expect(renderToStaticMarkup(createElement(TokenSaverLine, { root: "/work/app" }))).toBe("");
});

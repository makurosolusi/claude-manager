import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { BoardBody } from "../src/web/components/work.board.tsx";

// test-only fixtures
const board: Board = { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], debt: [], card: null, steps: [{ id: "T-12", text: "T-12 Add login", state: "doing" }, { id: "T-13", text: "Write docs", state: "done" }] };
const html = (onAsk?: () => void) => renderToStaticMarkup(<BoardBody board={board} loading={false} error={null} onAsk={onAsk} roomy />);

test("the enlarged board asks about any task, beside its link, only when a message can be sent", () => {
  const out = html(() => {});
  for (const title of ["Add login", "Write docs"]) expect(out).toMatch(new RegExp(`</a><fieldset [^>]*><div [^>]*>(?:(?!</a>).)*?aria-label="Ask about ${title}"`));
  expect(html()).not.toContain('aria-label="Ask about');
});

import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Card } from "../src/board/board.types.ts";
import { StepItem } from "../src/web/components/work.board.tsx";
import { WorkCard } from "../src/web/components/work.card.tsx";
import { TasksPanel } from "../src/web/components/tasks.panel.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { closeHref } from "../src/web/lib/tasks.route.ts";

// T-409: Tasks opened from inside a chat (Work card "Show more", a task in the Work board) must keep that chat, or Back lands on a new chat.
const g = globalThis as { location?: unknown };
const atChat = (hash: string) => { g.location = { hash }; };
afterEach(() => { delete g.location; });

const MORE: Card = { state: "open", done: [], debt: [], next: ["T-1 a", "T-2 b", "T-3 c", "T-4 d", "T-5 e", "T-6 f"], nextMore: 4, open: 6, at: "2026-12-14T10:00:00Z" } as unknown as Card; // test-only
const step = { id: "T-2", state: "doing", text: "T-2 Ship it", owner: "coder" } as unknown as Parameters<typeof StepItem>[0]["step"]; // test-only
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&"));

describe("Tasks opened from a chat keeps that chat", () => {
  test("the Work card's Show more link carries the open chat, so Back returns to it", () => {
    atChat("#/workspace?root=%2Fp&chat=m1");
    const to = hrefs(renderToStaticMarkup(createElement(WorkCard, { card: MORE }))).find((h) => h.includes("view=tasks"));
    expect(to).toBe("#/workspace?root=%2Fp&chat=m1&view=tasks");
    expect(closeHref(parseHash(to!).params)).toBe("#/workspace?root=%2Fp&chat=m1");
  });

  test("a task in the Work board opens on that task, still in the open chat", () => {
    atChat("#/workspace?root=%2Fp&chat=m1");
    const to = hrefs(renderToStaticMarkup(createElement(StepItem, { step })))[0]!;
    expect(to).toBe("#/workspace?root=%2Fp&chat=m1&view=tasks&task=T-2");
    expect(closeHref(parseHash(to).params)).toBe("#/workspace?root=%2Fp&chat=m1");
  });

  test("the Tasks page those links lead to says Back to chat and goes to the chat", () => {
    const params = parseHash("#/workspace?root=%2Fp&chat=m1&view=tasks&task=T-2").params;
    const html = renderToStaticMarkup(createElement(TasksPanel, { place: "full", params, children: null }));
    expect(html).toContain("Back to chat");
    expect(hrefs(html)).toContain("#/workspace?root=%2Fp&chat=m1");
  });

  test("with no chat open the links stay as before", () => {
    atChat("#/workspace?root=%2Fp");
    expect(hrefs(renderToStaticMarkup(createElement(StepItem, { step })))[0]).toBe("#/workspace?root=%2Fp&view=tasks&task=T-2");
  });
});

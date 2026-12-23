// Chat rows are drawn once and kept (useKeptRows): a change of language must still reach the words on them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Card } from "../src/board/board.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread, type Crew } from "../src/web/components/workspace.chat.tsx";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const noop = () => {};
let restore = () => {};
const real = globalThis.fetch;
beforeAll(() => {
  restore = installTinyDom();
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
});
afterAll(async () => { setCurrentLang("en"); globalThis.fetch = real; await Bun.sleep(20); restore(); });

test("kept rows follow the language: a hand-off card and the closing card", () => {
  const empty = emptyView();
  const view: ChatView = {
    ...empty,
    chat: {
      ...empty.chat,
      messages: [{ id: "u1", role: "user", text: "do it", toolIds: [] }, { id: "a1", role: "assistant", text: "Handed over.", toolIds: ["t1"] }],
      tools: { t1: { id: "t1", name: "Agent", input: { subagent_type: "coder", description: "Add login" }, status: "done" } },
    },
  };
  const card: Card = { at: "2026-12-23T10:00:00Z", state: "open", done: ["Add login"], debt: [], next: [], open: 3 };
  const box = tinyBox();
  const root = createRoot(box);
  const earlier = { items: [], before: null, loading: false, error: null } as never;
  const pending: never[] = [];
  const crew = { speaker: CLAUDE_SPEAKER, card } as Crew;
  const draw = () => flushSync(() => root.render(<ChatThread view={view} earlier={earlier} onLoadEarlier={noop} hasTranscript={false} pending={pending} onDismissPending={noop} running={false} crew={crew} />));

  draw();
  expect(markupOf(box)).toContain("Delegated to");
  expect(markupOf(box)).toContain("Still open: 3");
  setCurrentLang("id");
  draw();
  expect(markupOf(box)).toContain("Diserahkan ke");
  expect(markupOf(box)).toContain("Belum selesai: 3");
  expect(markupOf(box)).not.toContain("Delegated to");
  expect(markupOf(box)).not.toContain("Still open");
  flushSync(() => root.unmount());
});

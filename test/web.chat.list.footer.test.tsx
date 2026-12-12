import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import type { ChatMessage, ToolCall } from "../src/web/lib/managers.model.ts";

const noop = () => {};
const call = (id: string): ToolCall => ({ id, name: "Bash", input: { command: `echo ${id}` }, status: "done" });
const tool = (id: string): ChatMessage => ({ id: `m-${id}`, role: "assistant", text: "", toolIds: [id], toolAt: { [id]: 0 } });

describe("MessageList: tool-only messages and turn footers", () => {
  const render = (afterId: string | null) => {
    const view = emptyView();
    view.chat = { ...view.chat, messages: [tool("t1"), tool("t2"), tool("t3")], tools: { t1: call("t1"), t2: call("t2"), t3: call("t3") } };
    view.footers = [{ afterId, costUsd: 0.5, durationMs: 4000, isError: false }];
    return renderToStaticMarkup(createElement(MessageList, { view, earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: noop, pending: [], onDismissPending: noop, hasTranscript: false }));
  };
  test("calls fold into one message, and the footer's message is never folded away", () => {
    const lis = (h: string) => h.match(/<li id=/g)?.length ?? 0;
    const kept = render("m-t2");
    expect(kept).toContain("$0.50"); // the footer hangs on m-t2, which therefore stays a message of its own
    expect(lis(kept)).toBe(2); // m-t1, and m-t2 with m-t3 folded into it
    expect(lis(render("elsewhere"))).toBe(1); // no footer on any of them: all three fold into the first
  });
});

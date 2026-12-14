import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import type { ActiveBot } from "../src/web/lib/workspace.turn.ts";

const bot = (i: number): ActiveBot => ({ taskId: `t${i}`, name: "coder", nickname: `Bot${i}`, step: "working", since: "2026-12-14T10:00:00Z" } as ActiveBot); // test-only
const six = Array.from({ length: 6 }, (_, i) => bot(i));

describe("strip render", () => {
  test("the terminal view's bots are chips that wrap, with no +N folding", () => {
    const html = renderToStaticMarkup(<ActivityStrip speaker={{ nickname: "Claude", role: "claude", title: "Claude", manager: false }} live mood="waiting" label="Waiting" bots={six} onOpenWorker={() => {}} />);
    expect(html).toContain("flex-wrap");
    expect(html).toContain("Bot5");
    expect(html).not.toContain("more");
  });
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownBoundary, QUOTE_DEPTH, renderMarkdown } from "../src/web/components/claude.md.preview.tsx";
import { ActivityStrip } from "../src/web/components/workspace.activity.tsx";
import { withFill } from "../src/web/components/workspace.composer.tsx";
import type { ToolCall } from "../src/web/lib/managers.model.ts";
import { inlineTokens } from "../src/web/lib/markdown.inline.ts";
import { mentionCandidates, mentionSegments } from "../src/web/lib/workspace.mention.ts";
import { personaFor, speakerOf } from "../src/web/lib/workspace.persona.ts";
import { planOf } from "../src/web/lib/workspace.plan.ts";
import { announcement, followUp, outcomeOf } from "../src/web/lib/workspace.turn.ts";

const html = (text: string) => renderToStaticMarkup(<div>{renderMarkdown(text)}</div>);
/** Render budget per hostile input, in ms (the review's bar). */
const BUDGET_MS = 200;

describe("markdown cannot freeze the page", () => {
  const hostile: [string, string][] = [
    ["20k unclosed [", "[".repeat(20_000)],
    ["220 KB of unclosed links", "[a](http://".repeat(20_000)],
    ["20k **", "**".repeat(20_000)],
    ["20k >", ">".repeat(20_000)],
    ["20k quote lines", ">\n".repeat(20_000)],
    ["20k *", "*a ".repeat(20_000)],
    ["20k backticks", "`".repeat(20_000)],
  ];
  for (const [name, text] of hostile) {
    test(`${name} renders in under ${BUDGET_MS} ms without throwing`, () => {
      const t = performance.now();
      expect(() => html(text)).not.toThrow();
      expect(performance.now() - t).toBeLessThan(BUDGET_MS);
    });
  }

  test("quotes nest at most QUOTE_DEPTH deep; deeper text shows as it is", () => {
    const out = html(">".repeat(50) + " deep");
    expect(out.split("<blockquote").length - 1).toBe(QUOTE_DEPTH);
    expect(out).toContain("deep");
  });

  test("a render error falls back to the text, preformatted", () => {
    expect(MarkdownBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const b = new MarkdownBoundary({ text: "# raw <b>", children: null });
    b.state = { failed: true };
    expect(renderToStaticMarkup(b.render() as never)).toBe('<pre class="font-sans whitespace-pre-wrap"># raw &lt;b&gt;</pre>');
  });
});

describe("markdown links and fences", () => {
  test("a URL keeps balanced parentheses; a space or a missing ) leaves text", () => {
    expect(inlineTokens("see [wiki](https://en.wikipedia.org/wiki/Bun_(software)) now")).toEqual([
      { t: "text", v: "see " }, { t: "link", v: "wiki", href: "https://en.wikipedia.org/wiki/Bun_(software)" }, { t: "text", v: " now" },
    ]);
    expect(inlineTokens("[a](https://x.y/ b)")).toEqual([{ t: "text", v: "[a](https://x.y/ b)" }]);
    expect(inlineTokens("[a](javascript:alert(1))")).toEqual([{ t: "text", v: "[a](javascript:alert(1))" }]);
    expect(inlineTokens("**bold** and *it* and `c`").map((x) => x.t)).toEqual(["strong", "text", "em", "text", "code"]);
  });

  test("a fence closes only on a run of backticks at least as long as its own", () => {
    const out = html("````md\n```js\nx\n```\n````\nafter");
    expect(out).toContain("```js\nx\n```");
    expect(out).toContain("<p>after</p>");
    expect(html("```\na\n```` \nb")).toContain("<p>b</p>");
  });
});

describe("chat fixes", () => {
  test("Ask a bot goes in front of a draft instead of replacing it; a starter still replaces", () => {
    const ask = followUp("coder");
    expect(withFill("", { text: ask, prefix: true })).toBe(ask);
    expect(withFill("  also check the tests", { text: ask, prefix: true })).toBe(`${ask}also check the tests`);
    expect(withFill("old", { text: "Starter" })).toBe("Starter");
  });

  test("a turn ends done only when it was seen to finish well; stopped and failed turns say so", () => {
    expect(outcomeOf({ ms: 10 }, false, false)).toBe("done");
    expect(outcomeOf({ ms: 10 }, true, false)).toBe("stopped");
    expect(outcomeOf({ ms: 10, isError: true }, false, false)).toBe("failed");
    expect(outcomeOf({}, false, true)).toBe("failed");
    expect(outcomeOf({}, false, false)).toBeNull(); // reloaded: nothing claims success
    const max = speakerOf({ id: "d", name: "Default", implicit: true, manager: "manager" } as never);
    const strip = (outcome: "done" | "stopped" | "failed" | null) => renderToStaticMarkup(<ActivityStrip speaker={max} live={false} mood="done" label="" bots={[]} summary="1 bot · 4s" outcome={outcome} />);
    expect(strip("done")).toContain("text-tone-success-fg");
    expect(strip("stopped")).toContain("Stopped");
    expect(strip("stopped")).not.toContain("text-tone-success-fg");
    expect(strip("failed")).toContain("Ended with an error");
    expect(strip(null)).toBe("");
  });

  test("the screen reader hears the start, one 'Waiting on N bots' and the end, nothing else", () => {
    const idle = { live: false, waiting: 0, outcome: null };
    const run = { live: true, waiting: 0, outcome: null };
    const wait = { live: true, waiting: 2, outcome: null };
    expect(announcement("Max", idle, run, false)).toBe("Max is working");
    expect(announcement("Max", run, wait, false)).toBe("Waiting on 2 helpers");
    expect(announcement("Max", wait, { ...wait, waiting: 1 }, true)).toBeNull();
    expect(announcement("Max", wait, { live: false, waiting: 0, outcome: "done" }, true)).toBe("Max finished");
    expect(announcement("Max", run, { live: false, waiting: 0, outcome: "stopped" }, false)).toBe("Max stopped");
    expect(announcement("Max", run, { live: false, waiting: 0, outcome: "failed" }, false)).toBe("Max ran into a problem");
    expect(announcement("Max", idle, idle, false)).toBeNull();
  });

  test("task ids keep counting after a delete, so a new task never takes an old number", () => {
    const call = (id: string, name: string, input: object): ToolCall => ({ id, name, input, status: "done" });
    const plan = planOf([
      call("1", "TaskCreate", { subject: "One" }), call("2", "TaskCreate", { subject: "Two" }),
      call("3", "TaskUpdate", { taskId: "1", status: "deleted" }), call("4", "TaskCreate", { subject: "Three" }),
      call("5", "TaskUpdate", { taskId: "3", status: "completed" }),
    ])!;
    expect(plan.map((p) => [p.id, p.text, p.status])).toEqual([["2", "Two", "pending"], ["3", "Three", "completed"]]);
  });

  test("bare @names are chips only when the project has them; @scope/pkg stays text otherwise", () => {
    const text = "run @Makefile and add @scope/pkg, see @README";
    expect(mentionCandidates(text)).toEqual(["Makefile", "scope/pkg", "README"]);
    expect(mentionSegments(text).every((s) => s.kind === "text")).toBe(true);
    const known = (p: string) => p === "Makefile" || p === "README";
    expect(mentionSegments(text, known).filter((s) => s.kind === "mention").map((s) => s.kind === "mention" && s.path)).toEqual(["Makefile", "README"]);
    expect(mentionSegments("see @src/a.ts")[1]).toEqual({ kind: "mention", path: "src/a.ts", dir: false });
  });

  test("personaFor takes a pool or a known kind", () => {
    expect(personaFor("coder", "preset").nickname).toBe(personaFor("coder", [{ name: "coder", kind: "preset" } as never]).nickname);
    expect(personaFor("coder", "custom").nickname).toBe("coder");
  });
});

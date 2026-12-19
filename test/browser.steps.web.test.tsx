import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { StepRow } from "../src/server/browser.steps.ts";
import { BrowserSteps, collapseRows, stepFacts } from "../src/web/components/browser.steps.tsx";
import { NoAgentBrowser } from "../src/web/components/workspace.browser.agent.tsx";
import { WorkspaceBrowser } from "../src/web/components/workspace.browser.tsx";

// test-only fixture
const row = (n: number, extra: Partial<StepRow> = {}): StepRow => ({ n, ts: 1000 + n, session: "s1", agent: "coder", profile: "p", target: "a.test/", verb: "click", decision: "allow", result: "ok", ...extra });

describe("steps timeline", () => {
  test("repeats fold into one entry with a count; a picture or a different result breaks the run", () => {
    const g = collapseRows([row(0), row(1), row(2), row(3, { verb: "snapshot" }), row(4, { thumb: "a.jpg" }), row(5), row(6, { result: "error" })]);
    expect(g.map((x) => [x.row.n, x.count])).toEqual([[2, 3], [3, 1], [4, 1], [5, 1], [6, 1]]);
  });

  test("facts read as words: time taken, failed requests, page errors", () => {
    expect(stepFacts({ ms: 420, net: 2, pageErr: 1 })).toBe("420 ms · 2 failed requests · 1 page error");
    expect(stepFacts({ ms: 1500 })).toBe("1.5 s");
    expect(stepFacts({})).toBe("");
  });

  test("refused and failed rows are tinted, repeats show ×N, newest first", () => {
    const html = renderToStaticMarkup(<BrowserSteps rows={[row(0), row(1), row(2, { result: "denied", reason: "paused" }), row(3, { result: "error", reason: "exit-1" })]} />);
    expect(html).toContain('data-result="denied"');
    expect(html).toContain("bg-tone-warning-bg");
    expect(html).toContain("bg-tone-danger-bg");
    expect(html).toContain("×2");
    expect(html).toContain("Clicked — held: you had control");
    expect(html.indexOf('data-result="error"')).toBeLessThan(html.indexOf('data-result="denied"'));
  });

  test("each live step reads like History: what it did in words and the place, not the verb and raw target", () => {
    const html = renderToStaticMarkup(<BrowserSteps rows={[row(0, { verb: "open", target: "127.0.0.1:5895/login", to: "127.0.0.1:5895/login" }), row(1, { arg: "Sign in", target: "127.0.0.1:5895/login" })]} />);
    expect(html).toContain("Opened This computer (port 5895)/login");
    expect(html).toContain("Clicked &#x27;Sign in&#x27;");
    expect(html).toContain("on This computer (port 5895)/login");
    expect(html).not.toContain("127.0.0.1");
    expect(html).not.toMatch(/>click</);
  });

  test("no rows says so", () => {
    expect(renderToStaticMarkup(<BrowserSteps rows={[]} />)).toContain("No steps yet");
    expect(renderToStaticMarkup(<BrowserSteps rows={[]} loading />)).toContain("Loading steps");
  });
});

describe("Browser tab", () => {
  test("the empty state says how to start a session", () => {
    const html = renderToStaticMarkup(<NoAgentBrowser />);
    expect(html).toContain("No agent browser yet");
    expect(html).toContain("claude-manager browser open");
  });

  test("the source switch marks the chosen source and hides the other pane", () => {
    const wb = {} as never;
    const preview = { pv: { items: [], error: null, remove() {}, add() {} }, entry: null, onError() {}, onOpenFile() {}, onAsk() {} } as never;
    const html = renderToStaticMarkup(<WorkspaceBrowser source="agent" onSource={() => {}} visible wb={wb} chatId={null} max={false} onMax={() => {}} canMax onToast={() => {}} preview={preview} />);
    expect(html).toMatch(/aria-pressed="false"[^>]*>My app/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Agent session/);
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import { ApprovalCard } from "../src/web/components/approval.card.tsx";
import { settledText } from "../src/web/components/approval.parts.tsx";
import { QuestionForm } from "../src/web/components/approval.question.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

beforeEach(resetSession);

const MIN = 60_000;
const approval = (over: Partial<Approval> = {}): Approval => ({
  id: "a1", managerId: "m1", requestId: "r1", tool: "Bash", kind: "tool", input: { command: "git push origin main --follow-tags && gh release create v1.2.0" },
  createdAt: new Date().toISOString(), expiresAt: null, status: "pending", ...over,
});
const html = (a: Approval, extra: object = {}) => renderToStaticMarkup(<ApprovalCard approval={a} deviceNames={{}} readOnly={false} {...extra} />).replaceAll("&#x27;", "'").replaceAll("&amp;", "&");
const buttons = (h: string) => [...h.matchAll(/<button(?:[^>]* aria-label="([^"]*)")?[^>]*>([^<]*)</g)].map((m) => m[1] ?? m[2]);
const run = (command: string) => html(approval({ input: { command } }));

describe("the approval card in plain words", () => {
  test("C17: the title is a sentence; the whole command waits, closed, under Details", () => {
    const long = `git push origin main && echo ${"x".repeat(600)}END`;
    const h = run(long);
    expect(h).toMatch(/<h3[^>]*>Send commits to the shared repository \(origin\)<\/h3>/);
    expect(h).toMatch(/<details(?![^>]*\bopen\b)[^>]*>/);
    expect(h).toContain("xEND");
  });
  test("C17: an unknown command is shown as it is, open, under a neutral title", () => {
    const h = run("frobnicate --now");
    expect(h).toMatch(/<h3[^>]*>Run a command<\/h3>/);
    expect(h).toMatch(/<details[^>]*\bopen\b/);
    expect(h).toContain("frobnicate --now");
  });
  test("C17: what else the request asks for is in Details too", () => {
    expect(html(approval({ input: { command: "ls", dangerouslyDisableSandbox: true } }))).toContain("dangerouslyDisableSandbox: true");
  });
  test("C18: the buttons name the action, and stay Allow and Deny when the title is neutral", () => {
    expect(buttons(html(approval()))).toEqual(["Publish", "Don't publish"]);
    expect(buttons(run("rm -rf build"))).toEqual(["Delete", "Don't delete"]);
    expect(buttons(run("frobnicate"))).toEqual(["Allow", "Deny"]);
  });
  test("C19: what cannot be undone says so and asks twice; the rest does not", () => {
    expect(html(approval())).toContain('data-twice="true"');
    expect(html(approval())).toContain("This cannot be undone");
    const calm = run("git status");
    expect(calm).not.toContain("data-twice");
    expect(calm).not.toContain("cannot be undone");
  });
  test("C20: the card says when it is refused by itself, from the real expiry only", () => {
    expect(html(approval({ expiresAt: new Date(Date.now() + 12 * MIN).toISOString() }))).toContain("Refused by itself in 12 min");
    expect(html(approval())).not.toContain("by itself");
  });
  test("C21: Always allow says where it is taken back, with a link to the list", () => {
    const rule = { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls *" }], behavior: "allow", destination: "localSettings" };
    const h = html(approval({ input: { command: "ls" }, suggestions: [rule] as never }), { cwd: "/p/acme" });
    expect(h).toContain('href="#/settings/claude-code?project=%2Fp%2Facme&q=permissions.allow"');
    expect(h).toContain("Take it back in Settings");
    const chat = html(approval({ input: { command: "ls" }, suggestions: [{ ...rule, destination: "session" }] as never }));
    expect(chat).toContain("Ends with this chat");
    expect(chat).not.toContain("Take it back in Settings");
  });
  test("S15: an answer nobody gave is said in plain words", () => {
    expect(settledText({ status: "denied", by: "host" }, {})).toBe("Cancelled: the chat stopped before you answered");
    expect(settledText({ status: "denied", by: "timeout" }, {})).toBe("Refused by itself: nobody answered in time");
    expect(settledText({ status: "denied", by: "away" }, {})).toBe("Refused by itself: you were away");
  });
  test("nothing on the card takes the focus by itself", () => {
    expect(html(approval()).toLowerCase()).not.toContain("autofocus");
  });
});

describe("the question form", () => {
  const ask = (question: string, multiSelect = false) => ({ question, header: "", multiSelect, options: [{ label: "Yes" }, { label: "No" }] });
  test("one Send, beside the last free-text field, off while nothing is chosen", () => {
    const h = renderToStaticMarkup(<QuestionForm questions={[ask("First?", true), ask("Second?")]} busy={false} onSubmit={() => {}} />);
    expect(h.match(/type="submit"/g)).toHaveLength(1);
    expect(h.indexOf('type="submit"')).toBeGreaterThan(h.lastIndexOf("<input"));
    expect(h.indexOf('type="submit"')).toBeLessThan(h.lastIndexOf("</fieldset>"));
    expect(h.match(/<button[^>]*type="submit"[^>]*>/)![0]).toContain('disabled=""');
  });

  test("the form says it is half answered only while an option is picked or Other holds text", async () => {
    const undo = installTinyDom();
    const box = tinyBox();
    const root = createRoot(box);
    try {
      flushSync(() => root.render(<QuestionForm questions={[ask("First?", true)]} busy={false} onSubmit={() => {}} />));
      const all = (n: Node): Node[] => [n, ...Array.from(n.childNodes).flatMap(all)];
      const find = (name: string) => all(box).find((n) => n.nodeName === name) as unknown as Element;
      const half = () => find("FORM").getAttribute("data-half-answered");
      const type = (value: string) => {
        const [, props] = Object.entries(find("INPUT")).find(([k]) => k.startsWith("__reactProps$"))!;
        flushSync(() => (props as { onChange: (e: object) => void }).onChange({ target: { value } }));
      };
      expect(half()).toBeNull();
      flushSync(() => press(box, "Yes"));
      expect(half()).toBe("");
      flushSync(() => press(box, "Yes"));
      expect(half()).toBeNull();
      type("   ");
      expect(half()).toBeNull();
      type("maybe");
      expect(half()).toBe("");
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's last scheduled work still needs the tiny page
      undo();
    }
  });
});

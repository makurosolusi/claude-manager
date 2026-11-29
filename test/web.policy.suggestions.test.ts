import { afterEach, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Suggestion } from "../src/policy/policy.suggest.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dismissSuggestion, suggestionAction, suggestionLine } from "../src/web/lib/policy.suggest.client.ts";
import { SuggestionList, SUGGESTIONS_TITLE } from "../src/web/components/policy.suggestions.tsx";

const item: Suggestion = { row: "reviewer", cap: "push", from: "ask", to: "allow", blocked: 20, asked: 3, lastAt: "2026-11-27T10:00:00.000Z", risk: "high", reason: "Suggested from 23 blocks in 7 days" };
const props = { items: [item], readOnly: false, busy: false, canApply: true, onApply: () => {}, onDismiss: () => {} };
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

test("the row reads as a sentence; the button says what happens", () => {
  expect(SUGGESTIONS_TITLE).toBe("Agents keep getting stopped here");
  expect(suggestionLine(item)).toBe("reviewer was stopped from pushing 23 times this week");
  expect(suggestionLine({ ...item, blocked: 1, asked: 0 })).toBe("reviewer was stopped from pushing 1 time this week");
  expect(suggestionAction(item)).toBe("Allow reviewer to push");
  expect(suggestionAction({ ...item, cap: "shell", to: "ask" })).toBe("Let reviewer ask before running shell commands");
});

test("the card shows the bold action, a risk badge beside it, Dismiss, and no File request; read-only has no buttons", () => {
  const html = renderToStaticMarkup(SuggestionList(props));
  expect(html).toContain("reviewer was stopped from <strong>pushing</strong> 23 times this week");
  expect(html).toContain("High risk");
  expect(html).not.toMatch(/risk high|· risk/);
  expect(html).toContain(">Allow reviewer to push</button>");
  expect(html).toContain(">Dismiss</button>");
  expect(html).not.toContain("File request");
  const ro = renderToStaticMarkup(SuggestionList({ ...props, readOnly: true }));
  expect(ro).toContain("<strong>pushing</strong>");
  expect(ro).not.toContain("<button");
});

/** Finds the onClick of the button whose text is `label` in the element tree (no hooks in SuggestionList, so it can be called). */
function click(node: unknown, label: string): (() => void) | undefined {
  if (!node || typeof node !== "object") return undefined;
  const el = node as ReactElement<{ children?: unknown; onClick?: () => void }>;
  if (el.props?.onClick && el.props.children === label) return el.props.onClick;
  for (const child of [el.props?.children].flat()) {
    const found = click(child, label);
    if (found) return found;
  }
  return undefined;
}

test("the action and Dismiss call their own handler with the item; the action is off when the policy can't be changed here", () => {
  const calls: string[] = [];
  const tree = SuggestionList({ ...props, onApply: (s) => calls.push(`apply ${s.row}.${s.cap}`), onDismiss: (s) => calls.push(`dismiss ${s.row}.${s.cap}`) });
  click(tree, "Allow reviewer to push")!();
  click(tree, "Dismiss")!();
  expect(calls).toEqual(["apply reviewer.push", "dismiss reviewer.push"]);
  const locked = renderToStaticMarkup(SuggestionList({ ...props, canApply: false })).match(/<button[^>]*>Allow reviewer/)![0];
  expect(locked).toContain("disabled");
});

test("Dismiss POSTs the cell; its Undo POSTs dismissed: false", async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    seen.push({ url, init });
    return url === "/api/session" ? Response.json({ token: "tok" }) : Response.json({ dismissed: true });
  }) as unknown as typeof fetch;
  await dismissSuggestion(item);
  await dismissSuggestion(item, false);
  const [on, off] = seen.filter((s) => s.url !== "/api/session");
  expect([on!.url, on!.init.method]).toEqual(["/api/policy/suggestions/dismiss", "POST"]);
  expect(JSON.parse(on!.init.body as string)).toEqual({ row: "reviewer", cap: "push", dismissed: true });
  expect(JSON.parse(off!.init.body as string)).toEqual({ row: "reviewer", cap: "push", dismissed: false });
});

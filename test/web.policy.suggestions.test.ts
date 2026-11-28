import { afterEach, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Suggestion } from "../src/policy/policy.suggest.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { applySuggestion, fileSuggestion, suggestionLine } from "../src/web/lib/policy.suggest.client.ts";
import { SuggestionList } from "../src/web/components/policy.suggestions.tsx";

const item: Suggestion = { row: "coder", cap: "shell", from: "ask", to: "allow", blocked: 12, asked: 0, lastAt: "2026-11-27T10:00:00.000Z", risk: "high", reason: "Suggested from 12 blocks in 7 days" };
const props = { items: [item], readOnly: false, busy: false, canApply: true, onApply: () => {}, onFile: () => {} };
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

test("the line reads cell, step, counts and risk", () => {
  expect(suggestionLine(item)).toBe("coder.shell: ask → allow · blocked 12× this week · risk high");
  expect(suggestionLine({ ...item, blocked: 3, asked: 5 })).toContain("blocked 3×, asked 5×");
});

test("the card renders a row with both actions; read-only shows the line without buttons", () => {
  const html = renderToStaticMarkup(SuggestionList(props));
  expect(html).toContain("coder.shell: ask → allow · blocked 12× this week · risk high");
  expect(html).toContain("Apply");
  expect(html).toContain("File request");
  const ro = renderToStaticMarkup(SuggestionList({ ...props, readOnly: true }));
  expect(ro).toContain("coder.shell");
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

test("Apply and File request call their own handler with the item", () => {
  const calls: string[] = [];
  const tree = SuggestionList({ ...props, onApply: (s) => calls.push(`apply ${s.row}.${s.cap}`), onFile: (s) => calls.push(`file ${s.row}.${s.cap}`) });
  click(tree, "Apply")!();
  click(tree, "File request")!();
  expect(calls).toEqual(["apply coder.shell", "file coder.shell"]);
  const locked = SuggestionList({ ...props, canApply: false });
  const apply = renderToStaticMarkup(locked).match(/<button[^>]*>Apply/)![0];
  expect(apply).toContain("disabled");
});

test("clients: Apply PATCHes the row with If-Match; File request POSTs the owner filing", async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    seen.push({ url, init });
    return url === "/api/session" ? Response.json({ token: "tok" }) : Response.json({ status: "filed", etag: "e2" });
  }) as unknown as typeof fetch;
  await applySuggestion(item, "e1");
  await fileSuggestion(item);
  const [patch, post] = seen.filter((s) => s.url !== "/api/session");
  expect(patch!.url).toBe("/api/policy/rows/coder");
  expect(patch!.init.method).toBe("PATCH");
  expect((patch!.init.headers as Record<string, string>)["If-Match"]).toBe("e1");
  expect(JSON.parse(patch!.init.body as string)).toEqual({ shell: "allow" });
  expect(post!.url).toBe("/api/policy/suggestions/file");
  expect(post!.init.method).toBe("POST");
  expect(JSON.parse(post!.init.body as string)).toEqual({ row: "coder", cap: "shell", decision: "allow" });
});

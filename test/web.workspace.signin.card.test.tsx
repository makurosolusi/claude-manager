// Signed out: the sign-in steps stand over the message box, not in a dialog that opens by itself (T-1662).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { AuthState, AuthView } from "../src/claude/claude.auth.types.ts";
import { COMPOSER_ID, WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { SignInCard, signInReason, type SignInGate } from "../src/web/components/workspace.signin.tsx";
import { saveDraft } from "../src/web/lib/chat.draft.ts";
import { useSignIn } from "../src/web/lib/chat.page.use.ts";
import { signInStep } from "../src/web/lib/claude.auth.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const view = (state: AuthState): AuthView => ({ state, method: null, checkedAt: "2026-12-03T10:00:00Z", login: { state: "idle", url: null } });
const gate = (state: AuthState | null, dialogOpen = false): SignInGate => {
  const v = state && view(state);
  return { auth: { view: v, err: null, step: signInStep(v), refresh: async () => {}, signIn: async () => {}, cancel: async () => {} }, dialogOpen };
};
const card = (g?: SignInGate) => renderToStaticMarkup(<SignInCard gate={g} />);

test("signed out: the card says so with one Sign in button, and Send gives the reason", () => {
  const html = card(gate("signed-out"));
  expect(html).toContain('role="status"');
  expect(html).toContain("Sign in to Claude to start");
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain(">Sign in</button>");
  expect(signInReason(gate("signed-out"))).toBe("Sign in first; your text stays here.");
  expect(card(gate("missing"))).toContain("Claude Code not found");
});

test("only token connections listed (his own gateway): no card and Send stays on", () => {
  expect(card(gate("connection"))).not.toContain("<button");
  expect(signInReason(gate("connection"))).toBeUndefined();
});

test("Claude Code not found: the reason under Send says that, not Sign in", () => {
  expect(signInReason(gate("missing"))).toBe("Claude Code was not found; your text stays here.");
});

test("a chat that is running and answering keeps Send on; the card may still show", () => {
  expect(signInReason(gate("signed-out"), true)).toBeUndefined();
  expect(card(gate("signed-out"))).toContain(">Sign in</button>");
});

test("signed in, not known, unknown or read-only: no card and nothing blocked", () => {
  for (const g of [gate("signed-in"), gate(null), gate("unknown"), undefined]) {
    expect(card(g)).not.toContain("Sign in");
    expect(signInReason(g)).toBeUndefined();
  }
});

test("while the sheet is open the card hides its steps, and Send stays off", () => {
  expect(card(gate("signed-out", true))).not.toContain("<button");
  expect(signInReason(gate("signed-out", true))).toBeDefined();
});

test("signed out but a message may still be answered: the card shows and Send stays on", () => {
  const g = gate("signed-out");
  g.auth.view!.mayAnswer = true;
  expect(card(g)).toContain(">Sign in</button>");
  expect(signInReason(g)).toBeUndefined();
});

const composer = (draftKey?: string) => (
  <WorkspaceComposer onSend={() => {}} working={false} onStop={() => {}} onNewChat={() => {}} meta={EMPTY_META} draftKey={draftKey}
    attach={{ items: [], notice: null, failed: false, busy: false, restore: () => {} } as never} placeholder="Ask" blockedReason={signInReason(gate("signed-out"))} />
);

test("Send is off with the reason and the draft stays in the box; an empty box does not repeat what the card says", () => {
  const stored = new Map<string, string>();
  const g = globalThis as unknown as { localStorage?: unknown };
  const real = g.localStorage;
  g.localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: () => {}, key: () => null, length: 0 };
  try {
    saveDraft("chat:m1", "my draft", []);
    const html = renderToStaticMarkup(composer("chat:m1"));
    expect(html).toContain("Sign in first; your text stays here.");
    expect(html).toMatch(/<button[^>]*aria-label="Send message"[^>]*disabled=""/);
    const empty = renderToStaticMarkup(composer());
    expect(empty).not.toContain("Sign in first");
    expect(empty).toMatch(/<button[^>]*aria-label="Send message"[^>]*disabled=""/);
  } finally {
    g.localStorage = real;
  }
});

let restore = (): void => undefined;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
});

test("a finished sign-in removes the card, says so and focuses the message box; a closing sheet waits", async () => {
  let focused = 0;
  const doc = document as unknown as { getElementById: (id: string) => unknown };
  const real = doc.getElementById;
  doc.getElementById = (id) => (id === COMPOSER_ID ? { focus: () => { focused++; } } : null);
  const box = tinyBox();
  const root = createRoot(box);
  const draw = async (g: SignInGate) => { flushSync(() => root.render(<SignInCard gate={g} />)); await Bun.sleep(10); };
  await draw(gate("signed-out"));
  expect(box.textContent).toContain("Sign in to Claude to start");
  await draw(gate("signed-in", true));
  expect(focused).toBe(0);
  await draw(gate("signed-in"));
  expect(box.textContent).toBe("Signed in to Claude.");
  expect(focused).toBe(1);
  flushSync(() => root.unmount());
  doc.getElementById = real;
});

test("Enter on the empty box, while Send is off, says why", async () => {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(composer()));
  expect(box.textContent).not.toContain("Sign in first");
  const textarea = (n: Node): Node | undefined => (n.nodeName === "TEXTAREA" ? n : [...n.childNodes].map(textarea).find(Boolean));
  const el = textarea(box)!;
  const props = Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as { onKeyDown: (e: object) => void };
  flushSync(() => props.onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault: () => {} }));
  expect(box.textContent).toContain("Sign in first; your text stays here.");
  flushSync(() => root.unmount());
});

test("signed out on load opens no dialog; the rail and problem card can still open it", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json(view("signed-out"))) as unknown as typeof fetch;
  let seen!: ReturnType<typeof useSignIn>;
  function Page() { seen = useSignIn(false); return null; }
  const root = createRoot(tinyBox());
  flushSync(() => root.render(<Page />));
  await Bun.sleep(30);
  expect(seen.auth.view?.state).toBe("signed-out");
  expect([seen.signIn, seen.gate?.dialogOpen]).toEqual([null, false]);
  flushSync(() => seen.openSignIn!());
  expect([seen.signIn !== null, seen.gate?.dialogOpen]).toEqual([true, true]);
  flushSync(() => root.unmount());
  globalThis.fetch = realFetch;
});

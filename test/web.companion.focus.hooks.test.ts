import { afterEach, beforeEach, expect, test } from "bun:test";
import { setFocusCapture } from "../src/web/lib/companion.focus.ts";
import { getAppConversation, resetAppConversation, startConversation, stopConversation } from "../src/web/lib/conversation.app.ts";
import { sendWorkspaceMessage } from "../src/web/lib/workspace.client.ts";
import { advance, fx, M, speak, useConversationFakes } from "./conversation.harness.ts";

// T-857 hooks: what the owner points at goes with his turn, as a trailing bracketed line of the message.

useConversationFakes();

const LINE = 'Owner may be pointing at: button "Save" on /settings/voice (ref button:Save)';
const SAVE = { ref: "button:Save", role: "button", label: "Save", route: "/settings/voice", from: "click" as const };
const g = globalThis as Record<string, unknown>;
const posted: Record<string, unknown>[] = [];
beforeEach(() => {
  resetAppConversation();
  posted.length = 0;
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/managers/") && init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return inner(url, init);
  }) as typeof fetch;
});
// The conversation is the app's one: its "ended" note would show in a later test file's message box.
afterEach(() => { setFocusCapture(null); resetAppConversation(); });

test("sendWorkspaceMessage puts the context after the text as a bracketed line; without one the text is unchanged", async () => {
  await sendWorkspaceMessage(M, "fix this", undefined, false, false, undefined, false, LINE);
  await sendWorkspaceMessage(M, "plain");
  expect(posted.map((b) => b.text)).toEqual([`fix this\n\n[${LINE}]`, "plain"]);
});

test("a spoken turn sent to the host carries what the owner pointed at when he started speaking", async () => {
  const capturedIn: string[] = [];
  setFocusCapture(() => (capturedIn.push(getAppConversation().state), SAVE));
  startConversation(M);
  await advance(0);
  fx.transcript = "change this button";
  await speak();
  expect(capturedIn).toEqual(["listening"]); // once, as speech began (the state still read listening), not again at the send
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ text: `change this button\n\n[${LINE}]`, dictated: true });
  stopConversation();
  await advance(0);
  expect(getAppConversation().state).toBe("off");
});

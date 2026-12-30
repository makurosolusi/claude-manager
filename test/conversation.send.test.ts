import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getAppConversation, resetAppConversation, startConversation, stopConversation } from "../src/web/lib/conversation.app.ts";
import { loadDraft, chatDraftKey } from "../src/web/lib/chat.draft.ts";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";
import { balloonOf } from "../src/web/lib/companion.status.ts";
import { advance, M, speak, useConversationFakes } from "./conversation.harness.ts";

// T-877: the companion's send asks again over a restarting host (about 30 s), keeps the owner's words when it gives up, tells him why, and
// one failed turn does not end the conversation (two in a row do).

useConversationFakes();

const g = globalThis as Record<string, unknown>;
let answers: number[] = []; // status per POST, in order; the last one repeats
const bodies: { uuid: string; text: string }[] = [];
const mem = new Map<string, string>();
let warn: ReturnType<typeof spyOn>;

beforeEach(() => {
  resetAppConversation();
  answers = [];
  bodies.length = 0;
  mem.clear();
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k), key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
  warn = spyOn(console, "warn").mockImplementation(() => {});
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === `/api/managers/${M}/messages` && init?.method === "POST") {
      bodies.push(JSON.parse(String(init.body)));
      const status = answers.length > 1 ? answers.shift()! : answers[0] ?? 200;
      return new Response(status === 200 ? "{}" : JSON.stringify({ error: `down ${status}` }), { status, headers: { "Content-Type": "application/json" } });
    }
    return inner(url, init);
  }) as typeof fetch;
});
// The store is the app's, not this file's: a note left in it shows in the chat box of the files that run after.
afterEach(() => { resetAppConversation(); warn.mockRestore(); delete g.localStorage; });

const draftOf = () => loadDraft(chatDraftKey(M))?.text;

describe("the companion's send", () => {
  test("a 503 is asked again under the same uuid, then lands; status stays sending meanwhile", async () => {
    answers = [503, 503, 200];
    startConversation(M);
    await advance(0);
    await speak();
    expect(getAppConversation().state).toBe("sending");
    expect(balloonOf({ ...getAppConversation(), workers: 0 })?.kind).toBe("sending");
    await advance(1000);
    await advance(2000);
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies.map((b) => b.uuid)).size).toBe(1);
    expect(getAppConversation().state).not.toBe("sending");
    expect(getAppConversation().state).not.toBe("off");
    expect(draftOf()).toBeUndefined();
    stopConversation();
    await advance(0);
  });

  test("a permanent 4xx is not retried: the reason is shown, the words are kept, the talk goes on", async () => {
    answers = [401];
    startConversation(M);
    await advance(0);
    await speak();
    await advance(0);
    expect(bodies).toHaveLength(1);
    expect(getAppConversation().state).toBe("listening");
    expect(getAppConversation().note?.text).toContain("Not signed in (401)");
    expect(draftOf()).toBe("hello there");
    expect(warn).toHaveBeenCalled();
    stopConversation();
    await advance(0);
  });

  test("a host that stays down for 30 s gives up with its reason; one failure does not stop, two in a row do", async () => {
    answers = [503];
    startConversation(M);
    await advance(0);
    await speak();
    await advance(30_000);
    expect(bodies.length).toBe(6); // the first ask and five more
    expect(getAppConversation().state).toBe("listening");
    expect(getAppConversation().note?.text).toContain("The dashboard is restarting (503)");
    expect(draftOf()).toBe("hello there");
    await speak();
    await advance(30_000);
    expect(getAppConversation().state).toBe("off");
    expect(getAppConversation().note?.text.startsWith(CONV_SAY.notSent)).toBe(true);
    expect(balloonOf({ ...getAppConversation(), workers: 0 })?.label).toBe("Couldn't send");
    expect(draftOf()).toBe("hello there\n\nhello there");
  });
});

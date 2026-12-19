import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import type { Earlier } from "../src/web/components/manager.session.actions.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { ManagersApiError, NotConfirmedError, outcomeUnknown, sendMessage, sendUntilLanded, whyOf } from "../src/web/lib/managers.client.ts";
import { sendWorkspaceMessage } from "../src/web/lib/workspace.client.ts";

// T-442: "Not sent: The dashboard did not answer" under a message the host had accepted.
const ID = "4b0cf840-1111-4222-8333-444455556666";
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
const noWait = () => Promise.resolve();

/** A dashboard that files every message by uuid like the host (one turn per uuid) and loses the first answer on the way back. */
function dashboard(lose: number, o: { status?: number } = {}) {
  const stored = new Map<string, string>();
  let posts = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "t" });
    const body = JSON.parse(String(init?.body)) as { uuid: string; text: string };
    posts++;
    if (!stored.has(body.uuid)) stored.set(body.uuid, body.text); // the host took it...
    if (posts <= lose) { // ...but the answer never made it (a slow host under memory pressure, a dropped connection)
      if (o.status) return Response.json({ error: "claude-manager host did not answer" }, { status: o.status });
      throw new TypeError("Load failed");
    }
    return Response.json({ accepted: true }, { status: 202 });
  }) as unknown as typeof fetch;
  return { stored, posts: () => posts };
}

describe("a send nobody answered, for a message the host took", () => {
  test("the bare send reports the failure (the bug's start)", async () => {
    dashboard(1);
    const err = await sendWorkspaceMessage(ID, "hi").catch((e: unknown) => e);
    expect(outcomeUnknown(err)).toBe(true);
  });

  test("asking again under the same uuid lands it: no failure, one stored message", async () => {
    const d = dashboard(1);
    const uuid = crypto.randomUUID();
    const r = await sendUntilLanded(() => sendWorkspaceMessage(ID, "hi", undefined, false, false, uuid), [1, 1, 1], noWait);
    expect(r.uuid).toBe(uuid);
    expect(d.posts()).toBe(2);
    expect([...d.stored.keys()]).toEqual([uuid]);
  });

  test("a timeout answer (504) from the dashboard is asked again the same way", async () => {
    const d = dashboard(2, { status: 504 });
    const uuid = crypto.randomUUID();
    await sendUntilLanded(() => sendMessage(ID, "hi", uuid), [1, 1, 1], noWait);
    expect(d.stored.size).toBe(1);
  });

  test("still no answer after every ask: not confirmed, never plain 'Not sent'", async () => {
    dashboard(99);
    const err = await sendUntilLanded(() => sendMessage(ID, "hi"), [1, 1], noWait).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotConfirmedError);
    expect(whyOf(err)).toContain("may still have arrived");
  });

  test("a refusal is shown as it is and not asked again", async () => {
    let posts = 0;
    globalThis.fetch = (async (url: string) => {
      if (url === "/api/session") return Response.json({ write: true, token: "t" });
      posts++;
      return Response.json({ error: "message is too long" }, { status: 400 });
    }) as unknown as typeof fetch;
    const err = await sendUntilLanded(() => sendMessage(ID, "hi"), [1, 1], noWait).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ManagersApiError);
    expect(posts).toBe(1);
  });

  test("an unconfirmed message reads 'Not confirmed', a refused one 'Not sent'", () => {
    const earlier: Earlier = { items: [], before: null, loading: false, error: null };
    const list = (pending: { key: string; text: string; error: string; unconfirmed?: boolean }[]) => renderToStaticMarkup(createElement(MessageList, {
      view: emptyView(), earlier, onLoadEarlier: () => {}, pending, onDismissPending: () => {}, hasTranscript: true,
    }));
    expect(list([{ key: "a", text: "hi", error: whyOf(new NotConfirmedError()), unconfirmed: true }])).toContain("Not confirmed: the dashboard did not answer");
    expect(list([{ key: "a", text: "hi", error: whyOf(new NotConfirmedError()), unconfirmed: true }])).not.toContain("Not sent");
    expect(list([{ key: "b", text: "hi", error: "message is too long" }])).toContain("Not sent: message is too long");
  });
});

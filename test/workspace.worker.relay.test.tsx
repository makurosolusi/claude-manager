import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkerView } from "../src/host/workers.types.ts";
import { WorkerRelay } from "../src/web/components/workspace.worker.relay.tsx";
import { relayBlock, relayText, TERMINAL_RELAY_NOTE } from "../src/web/lib/workspace.relay.ts";

// "Message <bot>": the owner's words reach one running worker through the chat's manager (SendMessage), as a normal turn.

const W = { taskId: "t1", agentId: "ab12", type: "coder", name: "wkr-coder-wordlist-id-01", status: "running" } as WorkerView; // test-only

describe("worker relay", () => {
  test("the turn names the worker and its agent id and asks for a SendMessage relay", () => {
    expect(relayText(W, "  also cover the Indonesian list  ")).toBe(
      '[Owner → wkr-coder-wordlist-id-01 (agentId ab12)] also cover the Indonesian list\n\nRelay this to that worker with SendMessage (to: "ab12"). Don\'t stop or restart it, and reply to me only if it answers.',
    );
    expect(relayText({ ...W, name: undefined }, "x")).toStartWith("[Owner → coder (agentId ab12)] x");
  });

  test("queued like the composer: a manager mid-turn never blocks it (the session reads it when the turn ends)", () => {
    // relayBlock takes no turn state on purpose: the send goes the composer's way, which the session queues mid-turn.
    expect(relayBlock(W, { terminal: false, readOnly: false })).toBeNull();
    expect(relayBlock({ ...W, status: "completed" }, { terminal: false, readOnly: false })).toBe("The worker is not running.");
    expect(relayBlock({ ...W, agentId: null }, { terminal: false, readOnly: false })).toContain("no agent id");
  });

  test("a terminal-held session disables the box with where to message instead", () => {
    expect(relayBlock(W, { terminal: true, readOnly: false })).toBe(TERMINAL_RELAY_NOTE);
    const off = renderToStaticMarkup(<WorkerRelay managerId="m1" manager="Max" worker={W} nick="Cody" terminal readOnly={false} />);
    expect(off).toContain("select it in the agents panel");
    expect(off).toMatch(/<textarea[^>]*disabled=""/);
    const on = renderToStaticMarkup(<WorkerRelay managerId="m1" manager="Max" worker={W} nick="Cody" terminal={false} readOnly={false} />);
    expect(on).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(on).toContain('aria-label="Message Cody"');
  });
});

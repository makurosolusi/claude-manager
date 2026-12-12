import { expect, test } from "bun:test";
import { pendingLabel, retryNote } from "../src/web/lib/claude.retry.ts";
import { mapLine } from "../src/host/chat.events.ts";
import { applyEvent, emptyChat } from "../src/web/lib/managers.model.ts";

const r = (status: number | null, error: string, attempt = 3, max = 10) => ({ attempt, max, status, error });

test("retryNote names the cause", () => {
  expect(retryNote(r(429, "rate_limit_error"))).toBe("Your Claude account hit its rate limit. Retrying (3 of 10)…");
  expect(retryNote(r(null, "rate_limit"))).toContain("rate limit");
  expect(retryNote(r(429, "rate_limit_error", 10))).toBe("Claude's rate limit is still in effect. Try again in a few minutes, or switch to a lighter model.");
  expect(retryNote(r(529, "overloaded_error"))).toBe("Claude is overloaded right now. Retrying (3 of 10)…");
  expect(retryNote(r(401, "authentication_failed"))).toContain("sign-in");
  expect(retryNote(r(403, "x"))).toContain("sign-in");
  expect(retryNote(r(500, "api_error"))).toBe("Something went wrong on Claude's side. Trying again (3 of 10).");
});

test("retryNote names the connection and where to fix it", () => {
  expect(retryNote(r(401, "authentication_failed"), "Proxy A")).toBe("Connection Proxy A was rejected. Replace its token in Settings › Claude › Connections.");
  expect(retryNote(r(429, "rate_limit_error"), "Proxy A")).toBe("Connection Proxy A hit its rate limit. Retrying (3 of 10)…");
  expect(retryNote(r(429, "rate_limit_error", 10), "Proxy A")).toContain("Settings › Claude › Connections");
  expect(retryNote(r(529, "overloaded_error"), "Proxy A")).toBe("Claude is overloaded right now. Retrying (3 of 10)…");
  expect(retryNote(r(401, "authentication_failed"), null)).toContain("sign-in");
});

test("an api_error system event carries its status and nested type into the chat state", () => {
  const ev = mapLine({ type: "system", subtype: "api_error", status: 429, attempt: 10, max_retries: 10, error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit", request_id: "req_secret" } }, { unknown: 0 } as never);
  expect(ev).toMatchObject({ type: "retry", status: 429, error: "rate_limit_error" });
  const s = applyEvent(emptyChat(), ev as never);
  expect(retryNote(s.retry!)).toStartWith("Claude's rate limit");
  expect(JSON.stringify(s.retry)).not.toContain("req_secret");
});

test("an accepted message waits visibly behind a running turn", () => {
  expect(pendingLabel(false, true)).toBe("Sending…");
  expect(pendingLabel(true, true)).toBe("Sent — Claude will see it at its next step");
  expect(pendingLabel(true, true, "Max")).toBe("Sent — Max will see it at its next step");
  expect(pendingLabel(true, false)).toBe("Sending…");
});

test("a default ManagersSocket is built without reading location (it is made during render)", async () => {
  const { ManagersSocket } = await import("../src/web/lib/managers.socket.ts");
  const saved = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: undefined, configurable: true });
  try {
    const s = new ManagersSocket({ getToken: async () => null, setTimer: () => 0, clearTimer: () => {} });
    s.close();
  } finally {
    if (saved) Object.defineProperty(globalThis, "location", saved); else delete (globalThis as { location?: unknown }).location;
  }
});

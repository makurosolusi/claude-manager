import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { refreshIdeas } from "../src/web/lib/ideas.client.ts";
import { TOKEN_HEADER } from "../src/server/write.guard.ts";

// T-1406: GET /api/ideas needs the session token (checkRead). A read without it is refused, so the list never shows.

const realFetch = globalThis.fetch;
const sent: (string | null)[] = [];
const warn = spyOn(console, "warn").mockImplementation(() => {});

beforeEach(() => {
  sent.length = 0;
  warn.mockClear();
  resetSession();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "session-token" });
    const token = new Headers(init?.headers).get(TOKEN_HEADER);
    sent.push(token);
    return token === "session-token"
      ? Response.json({ open: [], discussed: [], deleted: [] })
      : Response.json({ error: "missing or invalid token" }, { status: 403 });
  }) as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; warn.mockRestore(); });

test("reading the idea list sends the session token the server asks for", async () => {
  await refreshIdeas("/p");
  expect(sent.at(-1)).toBe("session-token");
  expect(warn).not.toHaveBeenCalled();
});

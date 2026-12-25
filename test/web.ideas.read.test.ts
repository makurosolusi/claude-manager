import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resetSession } from "../src/web/lib/api.write.ts";
import { createIdea, refreshIdeas, useIdeaList } from "../src/web/lib/ideas.client.ts";
import { TOKEN_HEADER } from "../src/server/write.guard.ts";

// T-1406: GET /api/ideas needs the session token (checkRead). A read without it is refused, so the list never shows.

const realFetch = globalThis.fetch;
const sent: (string | null)[] = [];
const read: string[] = [];
const saved: { id: string; text: string }[] = [];
const warn = spyOn(console, "warn").mockImplementation(() => {});

beforeEach(() => {
  sent.length = 0;
  warn.mockClear();
  resetSession();
  saved.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "session-token" });
    const token = new Headers(init?.headers).get(TOKEN_HEADER);
    if (init?.method === "POST") {
      saved.push({ id: "i1", text: "New idea" });
      return Response.json({ idea: saved[0] });
    }
    sent.push(token);
    read.push(url);
    return token === "session-token"
      ? Response.json({ open: saved, discussed: [], deleted: [] })
      : Response.json({ error: "missing or invalid token" }, { status: 403 });
  }) as unknown as typeof fetch;
});
afterAll(async () => {
  saved.length = 0; // the save above filled every list read so far, and they are kept for the whole run
  await Promise.all(["", "/p"].map(refreshIdeas));
  globalThis.fetch = realFetch;
  warn.mockRestore();
});

test("reading the idea list sends the session token the server asks for", async () => {
  await refreshIdeas("/p");
  expect(sent.at(-1)).toBe("session-token");
  expect(warn).not.toHaveBeenCalled();
});

/** The list a message box of `root` would draw now. */
function shown(root: string): string {
  const Box = () => createElement("p", null, useIdeaList(root)?.open.map((i) => i.text).join());
  return renderToStaticMarkup(createElement(Box));
}

test("after a save the list is read with the token and holds the new idea", async () => {
  await refreshIdeas("/p");
  expect(shown("/p")).toBe("<p></p>");
  sent.length = 0;
  read.length = 0;
  await createIdea({ text: "New idea" } as Parameters<typeof createIdea>[0]);
  for (let i = 0; i < 50 && shown("/p") === "<p></p>"; i++) await Bun.sleep(1);
  // A save reads every project this process has read, also earlier test files': one of them is ours, all with the token.
  expect(read.filter((url) => url.endsWith(`?root=${encodeURIComponent("/p")}`))).toHaveLength(1);
  expect(new Set(sent)).toEqual(new Set(["session-token"]));
  expect(shown("/p")).toBe("<p>New idea</p>");
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionDetailFull } from "../src/server/session.detail.types.ts";
import { ApiRequestError } from "../src/web/lib/api.client.ts";
import { chatGone, reopenChat,wantsReopen, type ReopenDeps } from "../src/web/lib/chat.reopen.ts";
import type { PastChat } from "../src/web/lib/workspace.use.ts";
import { ReopenProblem } from "../src/web/components/workspace.reopen.tsx";

// test-only ids
const SID = "4b0cf840-1111-4222-8333-000000000077";
const ROOT = "/work/app";
const session = (over: Partial<SessionDetailFull["session"]> = {}) =>
  ({ session: { id: SID, title: "Fix login", project_cwd: ROOT, main_agent: null, last_ts: "2026-12-01T10:00:00Z", ...over } } as unknown as SessionDetailFull);

function deps(detail: () => Promise<SessionDetailFull>, run: ReopenDeps["run"] = async () => ({ ok: true, id: "m-new" })) {
  const ran: PastChat[] = [];
  return { ran, d: { detail, run: async (o: PastChat) => { ran.push(o); return run(o); } } satisfies ReopenDeps };
}

describe("Locate on a chat that is not open", () => {
  test("only a link that asks for it reopens a chat", () => {
    expect(wantsReopen(new URLSearchParams("chat=x&reopen=1"))).toBe(true);
    expect(wantsReopen(new URLSearchParams("chat=x"))).toBe(false);
  });
  test("reopens it as the sidebar reopens a past chat (resume first, as a Workspace chat), then opens it in its project", async () => {
    const { ran, d } = deps(async () => session());
    expect(await reopenChat(SID, d)).toEqual({ ok: true, root: ROOT, id: "m-new" });
    expect(ran).toEqual([{ sessionId: SID, title: "Fix login", cwd: ROOT, lastTs: "2026-12-01T10:00:00Z", agent: "claude", continueOptions: ["resume", "fork"], workspace: true }]);
    const team = deps(async () => session({ main_agent: "manager" }));
    await reopenChat(SID, team.d);
    expect(team.ran[0]!.agent).toBe("manager");
  });
  test("a chat with no record left says so plainly, and never starts anything", async () => {
    const { ran, d } = deps(() => Promise.reject(new ApiRequestError(`/api/sessions/${SID}`, 404, "not found")));
    expect(await reopenChat(SID, d)).toEqual({ ok: false, gone: true, why: chatGone() });
    expect(ran).toEqual([]);
  });
  test("a reopen the host refuses says why", async () => {
    const { d } = deps(async () => session(), async () => ({ ok: false, fail: { text: "manager cap reached (4)", idleId: null, cap: true, fork: false } }));
    expect(await reopenChat(SID, d)).toEqual({ ok: false, gone: false, why: "Could not reopen that chat: manager cap reached (4)" });
  });
  test("the problem page names what still exists: the project's chats and the Machine page", () => {
    const html = renderToStaticMarkup(<ReopenProblem why={chatGone()} root={ROOT} />);
    expect(html).toContain(chatGone());
    expect(html).toContain(`href="#/workspace?root=${encodeURIComponent(ROOT)}"`);
    expect(html).toContain('href="#/machine"');
    expect(html).not.toContain("This chat is not available");
  });
});

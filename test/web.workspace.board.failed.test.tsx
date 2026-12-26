import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BoardCard } from "../src/web/components/workspace.board.card.tsx";
import { setCurrentLang as setLang } from "../src/lang/lang.ts";
import { noteOf } from "../src/web/components/workspace.board.decide.tsx";
import { actionWords } from "../src/web/lib/approval.sentence.ts";
import { failureOf } from "../src/web/lib/workspace.board.failed.ts";
import { cardFacts, type CardFacts } from "../src/web/lib/workspace.board.status.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { ChatLine, ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";

const row = (extra: Partial<ManagerRow>) => ({ id: "c", status: "exited", ...extra }) as ManagerRow;
const exit = (reason: string, extra: object = {}) => ({ reason, code: 1, at: "2026-06-01T00:00:00Z", ...extra }) as ManagerRow["exit"];

afterEach(() => setLang("en"));

describe("why a board card stopped", () => {
  test("says the chat's own exit words and offers the chat's action", () => {
    expect(failureOf(row({ exit: exit("crash", { detail: "host stopped while it was working" }) }))).toMatchObject({ label: "Resume", resume: true });
    const startup = failureOf(row({ exit: exit("startup-failed", { detail: "spawn claude ENOENT" }) }));
    expect(startup).toMatchObject({ label: "Try again", resume: true });
    expect(startup.why).toContain("spawn claude ENOENT");
  });
  test("a signed-out chat asks for a sign-in, a failed turn shows its error line", () => {
    expect(failureOf(row({ exit: exit("startup-failed", { problem: "signed-out" }) }))).toEqual({ why: "Claude is not signed in", label: "Sign in", resume: false });
    const turn = failureOf(row({ status: "waiting", lastTurnOk: false, lastError: { class: "server", message: "overloaded", at: "2026-06-01T00:00:00Z" } as ManagerRow["lastError"] }));
    expect(turn.why).toContain("overloaded");
    expect(turn).toMatchObject({ label: "Open", resume: false });
  });
  test("with no known reason it says so and opens the chat, in both languages", () => {
    expect(failureOf(undefined)).toEqual({ why: "It stopped without saying why", label: "Open", resume: false });
    expect(failureOf(row({ exit: exit("crash") })).why).toBe("It stopped without saying why");
    setLang("id");
    expect(failureOf(undefined)).toEqual({ why: "Berhenti tanpa keterangan", label: "Buka", resume: false });
  });
  test("the card shows the reason and the named button", () => {
    const facts = { node: { root: { id: "/p", name: "shop", path_display: "~/p" }, pinned: false }, status: "needs", failed: true, lead: null, now: null, since: null, helpers: 0, open: 0, ready: 0, act: { kind: "open", chat: "c" }, at: null, paused: null } as unknown as CardFacts;
    const html = renderToStaticMarkup(<BoardCard facts={facts} now={0} selected={false} editable onOpen={() => {}} onAct={() => {}} failure={{ why: "Claude is not signed in", label: "Sign in", press: () => {} }} />);
    expect(html).toContain("Claude is not signed in");
    expect(html).toContain(">Sign in</button>");
  });
});

describe("an approval answered on the card", () => {
  const chat = { id: "c", agent: "manager", at: null, unread: false, state: { state: "waiting", reason: "approval", since: 100, workers: 0, asks: 0 } } as unknown as ChatLine;
  const node = { root: { id: "/p", name: "shop" }, chats: [chat], worktrees: [], hiddenWorktrees: [], hiddenNodes: [], at: null, pinned: false } as unknown as ProjectNode;
  const feed = { live: [], workers: {}, fresh: true };

  test("moves the project to Working at once, but not for a wait that started later", () => {
    expect(cardFacts(node, feed, []).status).toBe("needs");
    expect(cardFacts(node, feed, [], new Map([["c", 200]])).status).toBe("working");
    expect(cardFacts(node, feed, [], new Map([["c", 50]])).status).toBe("needs");
  });
  test("the note names the project, and a refused deletion says so in both languages", () => {
    const bash = (command: string, lang: "en" | "id") => actionWords({ tool: "Bash", input: { command } }, lang);
    for (const lang of ["en", "id"] as const) {
      expect(bash("rm -rf build", lang).verb).toBe("Delete");
      expect(bash("docker compose down -v", lang).verb).toBe("Delete");
      expect(bash("npm uninstall left-pad", lang).verb).not.toBe("Delete"); // "Hapus" on the button, yet no file deletion
    }
    expect(noteOf("shop", "Denied", true)).toBe("shop: not deleted");
    expect(noteOf("shop", "Denied", false)).toBe("shop: denied");
    setLang("id");
    expect(noteOf("shop", "Ditolak", true)).toBe("shop: tidak dihapus");
    expect(noteOf("shop", "Diizinkan", false)).toBe("shop: diizinkan");
  });
});

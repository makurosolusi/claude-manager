import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import type { AuthView } from "../src/claude/claude.auth.types.ts";
import { ApprovalCard } from "../src/web/components/approval.card.tsx";
import { openedHref, openFolderFailure } from "../src/web/components/workspace.open.folder.tsx";
import { authStatus, WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { LiveRow } from "../src/web/components/workspace.recents.tsx";
import { buildSidebar, NO_FILTERS } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { LOGIN_COMMAND, SignInSheet, SIGN_IN_COPY, type Auth } from "../src/web/components/workspace.signin.tsx";
import { ProblemCard } from "../src/web/components/workspace.states.tsx";
import { alwaysChoice } from "../src/web/lib/approval.always.ts";
import type { SignInStep } from "../src/web/lib/claude.auth.ts";
import { pausedNote } from "../src/web/lib/workspace.model.ts";

// test-only fixtures
const noop = () => {};
const root = { id: "r1", name: "acme", path_display: "/p/acme" };
const view = (state: AuthView["state"], login: Partial<AuthView["login"]> = {}): AuthView =>
  ({ state, method: null, checkedAt: "2026-12-03T10:00:00Z", login: { state: "idle", url: null, ...login } });
const auth = (step: SignInStep, v: AuthView | null = view("signed-out")): Auth =>
  ({ view: v, err: null, step, refresh: async () => {}, signIn: async () => {}, cancel: async () => {} });
const sheet = (step: SignInStep, v?: AuthView) => renderToStaticMarkup(createElement(SignInSheet, { open: true, auth: auth(step, v), onClose: noop, onDone: noop }));
const approval = (suggestions: unknown[]): Approval => ({
  id: "a1", managerId: "m1", requestId: "p1", tool: "Bash", kind: "tool", input: { command: "git status" },
  createdAt: "2026-12-03T10:00:00Z", expiresAt: null, status: "pending", suggestions,
} as unknown as Approval);
const RULES = { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git status" }], behavior: "allow", destination: "localSettings" };
const DIRS = { type: "addDirectories", directories: ["/PROJ"], destination: "session" };
const EDITS = { type: "setMode", mode: "acceptEdits", destination: "session" };

describe("approval card: one compact row", () => {
  test("Always is a short button; what it remembers is listed under the row", () => {
    expect(alwaysChoice([RULES, DIRS, EDITS])).toEqual({ button: "Always allow", items: ["Bash(git status) in this project", "access to /PROJ for this chat", "all edits for this chat"] });
    expect(alwaysChoice([EDITS])?.button).toBe("Allow for this chat");
    expect(alwaysChoice([{ type: "addRules" }])).toBeNull();
    const html = renderToStaticMarkup(createElement(ApprovalCard, { approval: approval([RULES, DIRS, EDITS]), deviceNames: {}, readOnly: false }));
    const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
    expect(buttons).toEqual(["Allow", "Always allow", "Deny"]);
    expect(html).toContain("Always allow remembers: Bash(git status) in this project · access to /PROJ for this chat · all edits for this chat");
  });
});

describe("sign-in sheet", () => {
  test("each step says what to do in plain words", () => {
    const ready = sheet("ready");
    expect(ready).toContain(SIGN_IN_COPY.ready.title);
    expect(ready).toContain("nothing is typed here");
    expect(ready).toContain(">Sign in</button>");
    expect(sheet("waiting", view("signed-out", { state: "waiting", url: "https://claude.ai/oauth" }))).toContain('href="https://claude.ai/oauth"');
    expect(sheet("waiting", view("signed-out", { state: "waiting" }))).not.toContain("Open the sign-in page");
    expect(sheet("timeout")).toContain("Sign-in took too long");
    expect(sheet("failed")).toContain(LOGIN_COMMAND);
    expect(sheet("local-only")).toContain("Sign in on the computer that runs claude-manager.");
    expect(sheet("connection")).toContain('href="#/settings/claude-code"');
    expect(sheet("missing")).toContain("Claude Code not found");
    expect(sheet("missing")).not.toContain(">Sign in</button>");
  });

  test("a sheet opened on a stale signed-in status offers Sign in instead of closing on its own", () => {
    expect(sheet("done", view("signed-in"))).toContain(">Sign in</button>");
  });

  test("a signed-out card offers Sign in only when the page can open the sheet", () => {
    const card = (onSignIn?: () => void) => renderToStaticMarkup(createElement(ProblemCard, { problem: "signed-out", detail: "", onRetry: noop, onSignIn }));
    expect(card(noop)).toContain(">Sign in</button>");
    expect(card()).not.toContain(">Sign in</button>");
    expect(renderToStaticMarkup(createElement(ProblemCard, { problem: "missing", detail: "", onRetry: noop, onSignIn: noop }))).not.toContain(">Sign in</button>");
  });
});

describe("rail: sign-in status, paused chats", () => {
  test("the bottom status follows the real sign-in state", () => {
    expect(authStatus({ view: null, err: null }).text).toBe("Checking sign-in…");
    expect(authStatus({ view: null, err: new Error("x") }).text).toBe("Unknown · Check now"); // D14: clicking opens the sheet, which reads the status again
    expect(authStatus({ view: view("signed-in"), err: null })).toMatchObject({ text: "Signed in to Claude", sheet: false });
    expect(authStatus({ view: view("connection"), err: null }).sheet).toBe(false);
    expect(authStatus({ view: view("signed-out"), err: null })).toMatchObject({ text: "Not signed in · Sign in", sheet: true });
    expect(authStatus({ view: view("signed-out", { state: "waiting" }), err: null }).text).toBe("Signing in…");
    expect(authStatus({ view: view("missing"), err: null }).sheet).toBe(true);
    const html = renderToStaticMarkup(createElement(WorkspaceRail, {
      roots: [root], root, chatId: undefined, recents: { live: [], past: [], loaded: true, more: false, loadMore: noop }, onNavigate: noop,
      auth: { view: view("signed-out"), err: null }, onSignIn: noop,
    }));
    expect(html).toMatch(/<button[^>]*>.*Not signed in · Sign in.*<\/button>/);
    expect(html).not.toContain("Open Folder"); // no app bridge in the browser build
  });

  test("a chat the idle reaper paused is quiet in the list (a message wakes it) and says so above the composer; one the limit holds says why", () => {
    const row = (reason: string) => {
      const m = { id: "c1", cwd: "/p/acme", name: "Fix login", status: "suspended", createdAt: "2026-12-03T09:00:00Z", lastEventAt: null, exit: { reason } } as never;
      const model = buildSidebar({ roots: [{ id: "/p/acme", name: "acme", path_display: "/p/acme" }], doc: emptySidebar(), managers: [m], titleOf: () => "Fix login", sort: "manual", filters: NO_FILTERS, query: "", now: Date.now() });
      return renderToStaticMarkup(createElement(LiveRow, { c: model.all[0]!.chats[0]!, hint: "Fix login", href: "#", current: false, onNavigate: noop, onRename: noop, onArchive: noop, onDelete: noop, select: { mode: false, on: false, pick: noop } }));
    };
    expect(row("reaped")).not.toMatch(/[Pp]aused/);
    expect(row("budget")).toContain("Paused: spending limit");
    expect(pausedNote({ status: "suspended", exit: { reason: "reaped" } }, false)).toBe("Paused to free up room. Send a message and Claude picks up where you left off.");
    expect(pausedNote({ status: "suspended", exit: { reason: "reaped" } }, true)).toBe("Picking up where you left off…");
    expect(pausedNote({ status: "suspended", exit: { reason: "owner" } }, false)).toBeNull();
    expect(pausedNote({ status: "waiting", exit: null }, false)).toBeNull();
  });
});

describe("Open Folder", () => {
  test("success and cancel stay quiet; a refusal or failure is said; success selects the folder by openedAt", () => {
    expect(openFolderFailure({ ok: true, openedAt: "t1" })).toBeNull();
    expect(openFolderFailure({ ok: false, reason: "cancelled" })).toBeNull();
    expect(openFolderFailure({ ok: false, reason: "refused", message: "that is your home folder" })).toBe("That folder can't be opened: that is your home folder");
    expect(openFolderFailure({ ok: false, reason: "failed" })).toBe("Could not open the folder: the app did not say why");
    expect(openedHref("2026-12-03T10:00:00.000Z")).toBe("#/workspace?opened=2026-12-03T10%3A00%3A00.000Z");
  });
});

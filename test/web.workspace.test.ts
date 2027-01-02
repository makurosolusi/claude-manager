import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import { ApprovalCard } from "../src/web/components/approval.card.tsx";
import { suggestionsOf } from "../src/web/components/approval.parts.tsx";
import { emptyView, mergeSnapshot } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { Greeting, Starters } from "../src/web/components/workspace.empty.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { SlashMenu } from "../src/web/components/workspace.slash.tsx";
import { ConnectingSkeleton,HostDownCard, ProblemCard, ReconnectingStrip, UsageStrip } from "../src/web/components/workspace.states.tsx";
import { CONNECTION_GUARD_MESSAGE } from "../src/policy/policy.denial.ts";
import { applyEvent, BLOCKED_PREFIX, blockedReason, emptyChat } from "../src/web/lib/managers.model.ts";
import { activeNav, crumbs, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { FILE_MAX_BYTES, IMAGE_MAX_BYTES, IMAGES_PER_MESSAGE, textWithFiles, validateAttachment, type Attachment } from "../src/web/lib/workspace.attach.ts";
import { alwaysLabel } from "../src/web/lib/approval.always.ts";
import { sendWorkspaceMessage, startChat } from "../src/web/lib/workspace.client.ts";
import { EMPTY_META, metaOf } from "../src/web/lib/workspace.meta.ts";
import { classifyProblem, greeting, STARTERS, toolSentence, usageNote } from "../src/web/lib/workspace.model.ts";
import { filterSlash, slashItems, slashQuery, slashStep } from "../src/web/lib/workspace.slash.ts";

// test-only fixtures
import { keepChatsOpen } from "./chats.open.ts";

keepChatsOpen();
const tool = (id: string, name: string, input: unknown = {}) => ({ id, name, input, status: "done" as const });
const approval = (over: Partial<Approval> & Record<string, unknown> = {}): Approval => ({
  id: "a1", managerId: "m1", requestId: "p1", tool: "Bash", kind: "tool", input: { command: "git push" },
  createdAt: "2026-12-03T10:00:00Z", expiresAt: null, status: "pending", ...over,
} as Approval);
const attach = (items: Attachment[] = []) => ({ items, notice: null, add: async () => {}, remove: () => {}, clear: () => {}, uploading: false, failed: false });
const noop = () => {};
const composer = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(WorkspaceComposer, {
  onSend: noop, working: false, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach: attach(), placeholder: "Reply to Claude", ...over,
} as never));

describe("workspace nav", () => {
  test("Workspace is the first item and owns its path and the root", () => {
    expect(NAV_GROUPS[0]!.items[0]).toMatchObject({ path: "/workspace", label: "Workspace" });
    expect(activeNav("/workspace")).toBe("/workspace");
    expect(activeNav("/")).toBe("/workspace");
    expect(crumbs("/workspace")).toEqual([{ label: "Workspace" }]);
  });
});

describe("workspace copy rules", () => {
  test("tool calls read as one plain sentence", () => {
    expect(toolSentence([tool("1", "Read", { file_path: "a" }), tool("2", "Read"), tool("3", "Read"), tool("4", "Bash")])).toBe("Read 3 files, ran a command");
    expect(toolSentence([tool("1", "Edit", { file_path: "a" }), tool("2", "Edit", { file_path: "a" }), tool("3", "Bash"), tool("4", "Bash")])).toBe("Edited 1 file, ran 2 commands");
    expect(toolSentence([tool("1", "mcp__calendar__list")])).toBe("Used list");
    expect(toolSentence([])).toBe("");
  });

  test("greeting follows the hour", () => {
    expect([greeting(8), greeting(14), greeting(20)]).toEqual(["Good morning", "Good afternoon", "Good evening"]);
  });

  test("a start failure is told apart by the host's code, never by its text", () => {
    expect(classifyProblem("signed-out")).toBe("signed-out");
    expect(classifyProblem("claude-missing")).toBe("missing");
    expect(classifyProblem(undefined)).toBe("other");
    expect(classifyProblem("Not logged in · Please run /login")).toBe("other");
  });

  test("the usage note shows from 80 % and says when it resets", () => {
    expect(usageNote({ type: "rate_limit", window: "five_hour", usedPct: 50 })).toBeNull();
    expect(usageNote({ type: "rate_limit", window: "five_hour", usedPct: 85 })).toContain("85% of your 5-hour usage limit");
    expect(usageNote({ type: "rate_limit", window: "seven_day", usedPct: 100 })).toContain("reached your weekly usage limit");
    expect(usageNote(null)).toBeNull();
  });

  test("meta takes the newest meta event; names or objects both work", () => {
    const m = metaOf([{ type: "meta", slashCommands: ["compact"] }, { type: "message" }, { type: "meta", slashCommands: ["/compact", "review"], skills: [{ name: "pdf" }], permissionMode: "plan", model: "claude-sonnet-4-6" }]);
    expect(m).toEqual({ slashCommands: ["/compact", "review"], skills: ["pdf"], permissionMode: "plan", model: "claude-sonnet-4-6" });
    expect(metaOf([{ type: "message" }])).toBeUndefined();
    expect(metaOf([{ type: "meta", permissionMode: "default" }, { type: "mode", permissionMode: "acceptEdits" }])?.permissionMode).toBe("acceptEdits");
    expect(metaOf([{ type: "mode", permissionMode: "plan" }])).toEqual({ slashCommands: [], skills: [], permissionMode: "plan", model: null });
  });
});

describe("slash menu", () => {
  const items = slashItems({ slashCommands: ["compact", "/review", "clear", "model"], skills: ["pdf", "compact"] }, [{ name: "clear", kind: "command", own: true }]);

  test("ours come first, names lose their slash, repeats collapse, and one of ours that is not offered here stays out", () => {
    expect(items.map((i) => `${i.kind}:${i.name}`)).toEqual(["command:clear", "command:compact", "command:review", "skill:pdf"]);
  });

  test("the query is the slash word; a space or a second word closes the menu", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/Com")).toBe("com");
    expect(slashQuery("/compact now")).toBeNull();
    expect(slashQuery("hello /x")).toBeNull();
  });

  test("filtering puts prefix matches first, then substring matches", () => {
    expect(filterSlash(items, "c").map((i) => i.name)).toEqual(["clear", "compact"]);
    expect(filterSlash(items, "view").map((i) => i.name)).toEqual(["review"]);
    expect(filterSlash(items, "zzz")).toEqual([]);
  });

  test("arrow keys wrap around; other keys do nothing", () => {
    expect(slashStep("ArrowDown", 3, 4)).toBe(0);
    expect(slashStep("ArrowUp", 0, 4)).toBe(3);
    expect(slashStep("a", 0, 4)).toBeNull();
    expect(slashStep("ArrowDown", 0, 0)).toBeNull();
  });

  test("the list is an ARIA listbox whose active option is selected", () => {
    const html = renderToStaticMarkup(createElement(SlashMenu, { listId: "L", items, active: 1, onPick: noop, onHover: noop }));
    expect(html).toContain('role="listbox"');
    expect(html).toMatch(/id="L-opt-1"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="L-opt-0"[^>]*aria-selected="false"/);
    expect(html).toContain("/compact");
  });

  test("the composer is a labelled combobox that points at no list while closed", () => {
    const html = composer();
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Reply to Claude"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("aria-controls");
  });
});

describe("composer controls", () => {
  test("Stop appears next to Send while a turn runs; Send stays", () => {
    expect(composer()).not.toContain('aria-label="Stop"');
    const working = composer({ working: true });
    expect(working).toContain('aria-label="Stop"');
    expect(working).toContain('aria-label="Send message"');
  });

  test("a blocked composer says why and keeps Send off", () => {
    const html = composer({ blockedReason: "This dashboard is read-only." });
    expect(html).toContain("This dashboard is read-only.");
    expect(html).toMatch(/aria-label="Send message"[^>]*disabled/);
  });

  test("attachment chips show progress, errors and a labelled Remove", () => {
    const html = composer({ attach: attach([
      { key: "a1", name: "shot.png", image: true, status: "uploading", progress: 40 },
      { key: "a2", name: "big.pdf", image: false, status: "error", progress: 0, error: "big.pdf is over 25 MB." },
    ]) });
    expect(html).toContain('aria-valuenow="40"');
    expect(html).toContain("big.pdf is over 25 MB.");
    expect(html).toContain('aria-label="Remove shot.png"');
  });
});

describe("attachment validation", () => {
  const f = (name: string, type: string, size: number) => ({ name, type, size });
  test("a picture is taken up to 50 MB (it is scaled down later); a bigger one and the 11th image are refused", () => {
    expect(validateAttachment(f("a.png", "image/png", IMAGE_MAX_BYTES + 1), 0)).toBeNull();
    expect(validateAttachment(f("a.png", "image/png", FILE_MAX_BYTES), 0)).toBeNull();
    expect(validateAttachment(f("a.png", "image/png", 60 * 1024 * 1024), 0)).toBe("a.png is over 50 MB.");
    expect(validateAttachment(f("a.png", "image/png", 10), IMAGES_PER_MESSAGE)).toContain("up to 10 images");
  });

  test("other files have their own cap and empty files are refused", () => {
    expect(validateAttachment(f("a.pdf", "application/pdf", FILE_MAX_BYTES + 1), 10)).toContain("over");
    expect(validateAttachment(f("a.pdf", "application/pdf", 1), 10)).toBeNull();
    expect(validateAttachment(f("e.txt", "text/plain", 0), 0)).toContain("empty");
  });

  test("saved files are named in the message; images are not", () => {
    const done = (over: Partial<Attachment>): Attachment => ({ key: "k", name: "n", image: false, status: "done", progress: 100, ...over });
    expect(textWithFiles("Summarise", [done({ path: "uploads/a.pdf" }), done({ image: true, id: "x" })])).toBe("Summarise\n\nAttached files:\n- uploads/a.pdf");
    expect(textWithFiles("Hi", [done({ image: true, id: "x" })])).toBe("Hi");
  });
});

describe("states", () => {
  test("connecting skeleton, reconnecting strip, usage strip", () => {
    expect(renderToStaticMarkup(createElement(ConnectingSkeleton))).toContain('aria-busy="true"');
    expect(renderToStaticMarkup(createElement(ReconnectingStrip))).toContain("Reconnecting…");
    expect(renderToStaticMarkup(createElement(ReconnectingStrip))).toContain('data-act="web"');
    const sign = renderToStaticMarkup(createElement(ReconnectingStrip));
    expect(sign).toStartWith('<p role="status" class="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">'); // one quiet line, no amber box
    expect(sign).toContain("Reconnecting… your chat is safe.");
    expect(renderToStaticMarkup(createElement(UsageStrip, { text: "You have used 90% of your 5-hour usage limit." }))).toContain("90%");
  });

  test("host down offers Start, read-only offers the terminal command", () => {
    const html = (canStart: boolean) => renderToStaticMarkup(createElement(HostDownCard, { cause: "refused", canStart, onStarted: noop }));
    expect(html(true)).toContain("Start Claude");
    expect(html(false)).toContain("claude-manager run");
  });

  test("not signed in and Claude Code missing each explain themselves", () => {
    const html = (problem: "signed-out" | "missing") => renderToStaticMarkup(createElement(ProblemCard, { problem, detail: "", onRetry: noop }));
    expect(html("signed-out")).toContain("Claude is not signed in");
    expect(html("missing")).toContain("Claude Code not found");
  });
});

describe("empty state and rail", () => {
  test("a greeting and exactly three starter chips", () => {
    expect(renderToStaticMarkup(createElement(Greeting))).toContain("What can I help with?");
    const html = renderToStaticMarkup(createElement(Starters, { onPick: noop }));
    expect(STARTERS).toHaveLength(3);
    expect(html.match(/<button/g)).toHaveLength(3);
  });

  test("the rail has New chat, the project and Recents with the open chat marked", () => {
    const live = { id: "c1", cwd: "/p/acme", name: "Fix login", status: "waiting", createdAt: "2026-12-03T09:00:00Z", lastEventAt: null } as never;
    const html = renderToStaticMarkup(createElement(WorkspaceRail, {
      roots: [{ id: "/p/acme", name: "acme", path_display: "/p/acme" }], root: { id: "/p/acme", name: "acme", path_display: "/p/acme" }, chatId: "c1",
      recents: { live: [live], past: [{ sessionId: "s9", title: "Old chat", cwd: "/p/acme", lastTs: null, continueOptions: ["resume"] } as never], loaded: true, more: false, loadMore: () => {} }, onNavigate: noop,
    }));
    expect(html).toContain("New chat");
    expect(html).toContain('role="tree" aria-label="Projects"'); // the projects pane replaced the dropdown
    expect(html).toMatch(/role="treeitem" aria-level="1" aria-label="acme[^"]*" aria-current="page"/);
    expect(html).toContain("Chats in </span>");
    expect(html).toContain("Old chat");
    expect(html).toMatch(/<a href="#\/workspace\?root=%2Fp%2Facme&amp;chat=c1"[^>]*aria-current="page"[^>]*>(?:<[^>]*>)*Fix login</);
  });
});

describe("conversation", () => {
  const events = [
    { type: "user", uuid: "u1", text: "check the repo" },
    { type: "message", msgId: "m1", text: "", toolUses: [{ id: "t1", name: "Read", input: { file_path: "a.ts" } }, { id: "t2", name: "Read", input: { file_path: "b.ts" } }] },
    { type: "tool_result", toolUseId: "t1", isError: false, preview: "x" },
    { type: "tool_result", toolUseId: "t2", isError: false, preview: "y" },
    { type: "message", msgId: "m2", text: "## Result\n\nAll **good**.", toolUses: [] },
  ];
  const html = renderToStaticMarkup(createElement(ChatThread, {
    view: mergeSnapshot(emptyView(), events), earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: noop, hasTranscript: false, pending: [], onDismissPending: noop, running: false,
  }));

  test("owner bubble on the right, Claude full width with Copy, tools as a sentence", () => {
    expect(html).toContain("ml-auto");
    expect(html).toContain("check the repo");
    expect(html).toContain("Read 2 files");
    expect(html).toContain("<strong>good</strong>");
    expect(html).toContain('aria-label="Copy reply"');
  });

  test("a denied event becomes a Blocked by Protection row", () => {
    const view = mergeSnapshot(emptyView(), [{ type: "denied", tool: "Bash" }]);
    const out = renderToStaticMarkup(createElement(ChatThread, { view, earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: noop, hasTranscript: false, pending: [], onDismissPending: noop, running: false }));
    expect(out).toContain("Blocked by Protection: Bash");
  });

  test("long chats skip off-screen rows", () => {
    expect(html).toContain("[content-visibility:auto]");
  });
});

describe("approval card: Always and Protection", () => {
  const render = (a: Approval) => renderToStaticMarkup(createElement(ApprovalCard, { approval: a, deviceNames: {} }));

  test("Always allow in this project shows only when the CLI sent suggestions", () => {
    expect(render(approval({ suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls *" }], behavior: "allow", destination: "localSettings" }] }))).toContain("Bash(ls *) in this project");
    expect(render(approval())).not.toContain("Always allow");
    expect(render(approval({ suggestions: [{ type: "addRules" }] }))).not.toContain("Always allow"); // a shape it cannot describe: no button
    expect(render(approval({ suggestions: [] }))).not.toContain("Always allow");
    expect(render(approval({ kind: "plan", suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] }))).not.toContain("allow all edits");
    expect(suggestionsOf(approval({ suggestions: [{ type: "setMode" }, { type: "addRules" }] }))).toHaveLength(2);
  });

  test("the Always label names every suggestion it will send, and nothing it cannot describe", () => {
    const setMode = { type: "setMode", mode: "acceptEdits", destination: "session" };
    const rules = { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "echo hello *" }], behavior: "allow", destination: "localSettings" };
    const dirs = { type: "addDirectories", directories: ["/PROJ"], destination: "session" };
    expect(alwaysLabel([setMode])).toBe("Allow all edits for this chat");
    expect(alwaysLabel([rules])).toBe("Always allow Bash(echo hello *) in this project");
    expect(alwaysLabel([rules, dirs])).toBe("Always allow Bash(echo hello *) in this project and allow access to /PROJ for this chat");
    expect(alwaysLabel([{ ...rules, behavior: "deny" }])).toBeNull();
    expect(alwaysLabel([setMode, { type: "setMode", mode: "bypassPermissions", destination: "session" }])).toBeNull();
    expect(alwaysLabel([])).toBeNull();
  });

  test("a matrix deny reaches the chat as the host's `denied` event and renders as a Blocked by Protection row", () => {
    const state = applyEvent(emptyChat(), { type: "denied", tool: "Bash" } as never);
    const notice = state.messages.at(-1)!;
    expect(notice.role).toBe("notice");
    expect(notice.text).toBe(`${BLOCKED_PREFIX}Bash`);
    const html = renderToStaticMarkup(createElement(ChatThread, { view: { ...emptyView(), chat: state }, earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: noop, hasTranscript: false, pending: [], onDismissPending: noop, running: false }));
    expect(html).toContain("Blocked by Protection");
    expect(html).toContain('href="#/settings/protection"');
    // No reason is known: it never says the tool "is not allowed here" (Bash is allowed; one step was stopped).
    expect(html).not.toContain("is not allowed here");
  });

  test("a connection-guard block says why in plain words, with the agent's own message in a closed Details fold", () => {
    const thread = (state: ReturnType<typeof emptyChat>) => renderToStaticMarkup(createElement(ChatThread, { view: { ...emptyView(), chat: state }, earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: noop, hasTranscript: false, pending: [], onDismissPending: noop, running: false }));
    const events = [
      { type: "user", uuid: "u1", text: "look" },
      { type: "message", msgId: "m1", text: "", toolUses: [{ id: "t1", name: "Bash", input: { command: "cat x" } }] },
      { type: "tool_result", toolUseId: "t1", isError: true, preview: CONNECTION_GUARD_MESSAGE },
      { type: "denied", tool: "Bash" },
    ];
    const state = events.reduce((s, ev) => applyEvent(s, ev as never), emptyChat());
    const at = state.messages.findIndex((m) => m.text.startsWith(BLOCKED_PREFIX));
    expect(blockedReason(state, at, "Bash")).toBe(CONNECTION_GUARD_MESSAGE);
    const html = thread(state);
    expect(html).toContain("Stopped one step that could read your saved sign-in keys. Nothing was read.");
    expect(html).not.toContain("is not allowed here");
    expect(html).toMatch(/<details[^>]*>(?!.*open)/);
    expect(html).toContain("<summary");
    expect(html).toContain("Details");
    expect(html).toContain(CONNECTION_GUARD_MESSAGE.split("›")[0]!.slice(0, 40));
    // The denied event may come before its result; and an ordinary tool error is no reason.
    const early = [events[0]!, events[1]!, events[3]!, events[2]!].reduce((s, ev) => applyEvent(s, ev as never), emptyChat());
    expect(blockedReason(early, early.messages.findIndex((m) => m.text.startsWith(BLOCKED_PREFIX)), "Bash")).toBe(CONNECTION_GUARD_MESSAGE);
    const plain = [events[0]!, events[1]!, { ...events[2]!, preview: "exit 1" }, events[3]!].reduce((s, ev) => applyEvent(s, ev as never), emptyChat());
    expect(blockedReason(plain, plain.messages.length - 1, "Bash")).toBeNull();
  });
});

describe("workspace client wire shapes", () => {
  test("a new chat asks for its own manager instead of the project's pinned one, flagged as a Workspace chat", async () => {
    const real = globalThis.fetch;
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "t" });
      body = JSON.parse(String(init?.body));
      return Response.json({ id: "m2" });
    }) as never;
    try {
      await startChat("/p/acme", "claude");
      expect(body).toMatchObject({ cwd: "/p/acme", separate: true, workspace: true });
    } finally {
      globalThis.fetch = real;
    }
  });

  test("a message posts its attachments as bare staged ids, as the messages route takes them", async () => {
    const real = globalThis.fetch;
    const posted: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "t" });
      posted.push({ url, body: JSON.parse(String(init?.body)) });
      return Response.json({ accepted: true });
    }) as never;
    try {
      const { uuid } = await sendWorkspaceMessage("m1", "look", [{ id: "img-1" }, { id: "img-2" }]);
      expect(posted[0]!.url).toBe("/api/managers/m1/messages");
      expect(posted[0]!.body).toEqual({ text: "look", uuid, attachments: ["img-1", "img-2"] });
      await sendWorkspaceMessage("m1", "spoken", undefined, false, false, "u2", true);
      expect(posted[1]!.body).toEqual({ text: "spoken", uuid: "u2", dictated: true });
      await sendWorkspaceMessage("m1", "called", undefined, false, false, "u3", "called");
      expect(posted[2]!.body).toEqual({ text: "called", uuid: "u3", dictated: true, aloud: true });
      await sendWorkspaceMessage("m1", "typed after a call", undefined, false, false, "u4");
      expect(posted[3]!.body).toEqual({ text: "typed after a call", uuid: "u4" });
    } finally {
      globalThis.fetch = real;
    }
  });
});

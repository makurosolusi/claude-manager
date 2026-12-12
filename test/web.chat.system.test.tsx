import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import { HOST_RESTART_NOTE } from "../src/host/crash.recovery.ts";
import { failoverNote } from "../src/host/connection.failover.ts";
import { approvalNoticeText } from "../src/host/manager.permission.ts";
import { markMessage } from "../src/control/message.mark.ts";
import { SystemMessage } from "../src/web/components/chat.system.tsx";
import { classifySystemMessage } from "../src/web/lib/chat.system.ts";
import { normalizeInlineLists } from "../src/web/lib/markdown.lists.ts";

// test-only fixtures
const cli = { by: "cli" } as never;
const peer = (id: string) => ({ by: `manager:${id}` }) as never;
const meta = { role: "user" as const, at: "2026-12-12T10:00:00.000Z" };
const approval = (over: Partial<Approval> = {}): Approval => ({
  id: "ap1", managerId: "m1", requestId: "r", tool: "Bash", kind: "tool", agentId: "coder", input: { command: "rm -rf dist", description: "Clean the build" },
  createdAt: "2026-12-12T10:00:00.000Z", expiresAt: null, status: "pending", ...over,
});
const notice = (a = approval()) => approvalNoticeText(a, " within 5 minutes or it is denied");
const html = (text: string, extra: Partial<Parameters<typeof SystemMessage>[0]> = {}) => renderToStaticMarkup(<SystemMessage text={text} role="user" at="2026-12-12T10:00:00.000Z" {...extra} />);

describe("classifySystemMessage", () => {
  test("a CLI message is an order from the owner, with no prefix in title or body", () => {
    const m = classifySystemMessage(markMessage("Ship the redesign\nthen test", cli), meta)!;
    expect(m).toMatchObject({ kind: "order", sender: { type: "owner-cli", name: "Owner via CLI" }, title: "Ship the redesign", body: "Ship the redesign\nthen test", time: meta.at });
    expect(`${m.title}${m.body}`).not.toContain("[claude-manager]");
  });
  test("a peer message names the manager and links it; the id is shortened when unknown to nameOf", () => {
    const named = classifySystemMessage(markMessage("hi", peer("abc")), { ...meta, nameOf: (id) => (id === "abc" ? "Rina" : undefined) })!;
    expect(named).toMatchObject({ kind: "peer", sender: { type: "manager", name: "Rina", managerId: "abc" } });
    expect(classifySystemMessage(markMessage("hi", peer("0123456789abcdef")), meta)!.sender.name).toBe("Manager 01234567");
    expect(classifySystemMessage(markMessage("hi", peer("unknown")), meta)!.sender.managerId).toBeUndefined();
  });
  test("a keyword on the first line sets the kind", () => {
    const kind = (t: string) => classifySystemMessage(markMessage(t, peer("x")), meta)!.kind;
    expect(kind("Report: all green")).toBe("report");
    expect(kind("## Owner order\ndo it")).toBe("order");
    expect(kind("Addendum - also lint")).toBe("addendum");
    expect(kind("Please read this addendum to the plan")).toBe("addendum");
    expect(kind("plain words")).toBe("peer");
  });
  test("an approval notice yields the worker, tool, command and deadline", () => {
    const m = classifySystemMessage(notice(), meta)!;
    expect(m).toMatchObject({ kind: "approval", sender: { name: "claude-manager" }, title: "Approval request", approval: { id: "ap1", worker: "coder", tool: "Bash", command: "rm -rf dist", deadline: "within 5 minutes" } });
    const open = classifySystemMessage(approvalNoticeText(approval(), " (the owner may answer first)"), meta)!;
    expect(open.approval!.deadline).toBe("owner may answer first");
  });
  test("host notes become notices with the prefix removed", () => {
    for (const t of ["[claude-manager] Reminder r1 is due: call Bo", HOST_RESTART_NOTE, failoverNote("a", "rate-limited", "b")]) {
      const m = classifySystemMessage(t, meta)!;
      expect(m.kind).toBe("notice");
      expect(m.body.startsWith("[claude-manager]")).toBe(false);
    }
  });
  test("system rows: compact and others; ordinary text is null", () => {
    expect(classifySystemMessage("Context compacted", { ...meta, system: "compact" })!.kind).toBe("compacted");
    expect(classifySystemMessage("Restarted", { ...meta, system: "restarted" })!.kind).toBe("notice");
    expect(classifySystemMessage("[Request interrupted by user]", { role: "notice" })!.kind).toBe("notice");
    expect(classifySystemMessage("hello there", meta)).toBeNull();
  });
});

describe("normalizeInlineLists", () => {
  test("splits an inline run into one line per item", () => {
    expect(normalizeInlineLists("Do: 1. a 2. b 3. c")).toBe("Do:\n\n1. a\n2. b\n3. c");
  });
  test("leaves a single marker, existing lists and fenced code alone", () => {
    expect(normalizeInlineLists("Step 1. only")).toBe("Step 1. only");
    expect(normalizeInlineLists("1. a 2. b\n- x 1. y 2. z")).toBe("1. a 2. b\n- x 1. y 2. z");
    expect(normalizeInlineLists("```\nDo: 1. a 2. b\n```")).toBe("```\nDo: 1. a 2. b\n```");
  });
});

describe("SystemMessage", () => {
  test("a CLI card shows chip and badge, a real list, and no prefix", () => {
    const out = html(markMessage("Do these: 1. build 2. test", cli));
    expect(out).toContain("Owner via CLI");
    expect(out).toContain(">Order<");
    expect(out).toContain("<ol");
    expect(out).not.toContain("[claude-manager]");
  });
  test("a peer card links to the sender's chat", () => {
    expect(html(markMessage("hi", peer("x")))).toContain('href="#/managers/x"');
  });
  test("Show more appears only for a long body", () => {
    expect(html(markMessage("short", cli))).not.toContain("Show more");
    expect(html(markMessage("word ".repeat(200), cli))).toContain("Show more");
    expect(html(markMessage(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"), cli))).toContain('aria-expanded="false"');
  });
  test("an approval: pending has Allow and Deny; read-only does not", () => {
    const pending = html(notice(), { ctx: { approvals: [approval()], readOnly: false } });
    expect(pending).toContain("Allow");
    expect(pending).toContain("Deny");
    expect(pending).toContain("rm -rf dist");
    expect(pending).toContain("Clean the build");
    const ro = html(notice(), { ctx: { approvals: [approval()], readOnly: true } });
    expect(ro).not.toContain(">Allow<");
    expect(ro).toContain("Read-only");
  });
  test("an answered approval shows who answered; a missing one says it is gone", () => {
    const answered = html(notice(), { ctx: { approvals: [approval({ status: "allowed", by: "dev1", answeredAt: "2026-12-12T10:01:00.000Z" })], deviceNames: { dev1: "Laptop" }, readOnly: false } });
    expect(answered).toContain("Allowed from Laptop");
    expect(answered).not.toContain(">Deny<");
    expect(html(notice(), { ctx: { approvals: [], readOnly: false } })).toContain("No longer waiting");
  });
  test("the compact divider is a separator of its own; the next CLI card stays a separate item", () => {
    const out = renderToStaticMarkup(<ul><li><SystemMessage text="Context compacted" role="notice" system="compact" at={1} summary="the summary" /></li><li><SystemMessage text={markMessage("hi", cli)} role="user" /></li></ul>);
    const [first, second] = out.split("</li><li>");
    expect(first).toContain('role="separator"');
    expect(first).toContain("the summary");
    expect(first).not.toContain("Owner via CLI");
    expect(second).toContain("Owner via CLI");
  });
  test("plain text keeps the old centred line", () => {
    expect(html("just text")).toContain("just text");
  });
});

import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NeedItem } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { NeedsActions } from "../src/web/components/needs.act.tsx";
import { NeedGroups } from "../src/web/components/needs.list.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { originOf, splitByChat } from "../src/web/lib/need.origin.ts";
import { needRow } from "../src/web/lib/overview.suggest.ts";
import { clockAt } from "../src/web/lib/workspace.dock.read.ts";

// Whose an item of "Needs you" is, and the two groups of the card beside a chat (T-1312).

const item = (n: number, managerId: string | null): NeedItem =>
  ({ key: `k${n}`, keys: [`k${n}`], kind: "question", at: 0, managerId, taskId: null, title: `Item ${n}`, tone: "warning", canSnooze: false });
const actions: NeedsActions = { busy: new Set(), act: () => {}, answerAll: () => {}, later: () => {}, back: () => {}, undoClosed: () => {}, said: [] };
const card = (items: NeedItem[]) => renderToStaticMarkup(createElement(NeedGroups, { items, chat: "m1", readOnly: true, now: 0, actions }));
const manager = (o: Partial<ManagerRow>) => ({ agent: "manager", callName: "gurita", cwd: "/home/x/panel-toko", ...o }) as ManagerRow;

describe("origin", () => {
  test("call name and the project's short name; Central and a hidden folder by name only", () => {
    expect(originOf(manager({}))).toBe("gurita · panel-toko");
    expect(originOf(manager({ agent: "central", central: true }))).toBe("Central");
    expect(originOf(manager({ cwd: "[path 1a2b3c4d]" }))).toBe("gurita");
  });
  test("a row shows the face beside the name, hidden from a screen reader that already hears the name", () => {
    const row = needRow(item(1, "m2"), { chats: [], approvals: [], requests: [], taskHref: () => "#/t" });
    const out = renderToStaticMarkup(createElement(NeedRowView, { row, who: "kambing · toko-online", animal: "kambing", now: 0, readOnly: true, actions, requests: [] }));
    expect(out).toMatch(/<span aria-hidden="true"[^>]*><span[^>]*data-animal="kambing"/);
    expect(out).toContain(`kambing · toko-online · ${clockAt(0)} · just now`);
  });
});

describe("the card beside a chat", () => {
  const items = [item(1, "m2"), item(2, "m1"), item(3, null), item(4, "m1")];
  test("this chat's and the others, each in the host's order", () => {
    const { own, others } = splitByChat(items, "m1");
    expect([own.map((i) => i.key), others.map((i) => i.key)]).toEqual([["k2", "k4"], ["k1", "k3"]]);
  });
  test("this chat's first, then the others under a heading with their count", () => {
    const out = card(items);
    expect(out).toMatch(/Item 2.*Item 4.*<h3[^>]*>From elsewhere <span[^>]*>2<\/span><\/h3>.*<ul aria-label="From elsewhere".*Item 1.*Item 3/);
    expect(out).toContain("This chat");
  });
  test("only this chat's has no heading; only others still has one", () => {
    expect(card([item(2, "m1")])).not.toContain("<h3");
    expect(card([item(1, "m2")])).toContain("<h3");
  });
  test("each group has its own pages, so the others are not behind this chat's", () => {
    const out = card([...[1, 2, 3, 4, 5, 6].map((n) => item(n, "m1")), item(7, "m2")]);
    expect(out).toContain("Item 4");
    expect(out).not.toContain("Item 5");
    expect(out).toContain("Item 7");
  });
});

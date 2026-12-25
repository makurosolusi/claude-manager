import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { appendHistory, HISTORY_MAX_LINES, historyPath, readHistory } from "../src/claude/connections.history.ts";
import type { ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { announce, announceTitle, fileOnNode, reportOnNode } from "../src/host/connection.announce.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { joinRole, leaveRole } from "../src/nodes/nodes.role.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const ev = (i: number, o: Partial<ConnSwitchEvent> = {}): ConnSwitchEvent => ({ // test-only
  at: `2026-12-12T10:00:${String(i % 60).padStart(2, "0")}.000Z`, host: "noc-1", from: { id: "a", name: "A", fp: "…aaaa·11111111" },
  to: { id: "b", name: "B", fp: "…bbbb·22222222" }, cause: "429", managers: [`m${i}`], workers: ["w1", "w2"], kind: "switch", ...o,
});

describe("connection announcements", () => {
  test("history keeps the last HISTORY_MAX_LINES lines in a 0600 file, newest read first", () => {
    for (let i = 0; i < HISTORY_MAX_LINES + 5; i++) appendHistory(ev(i));
    const lines = readFileSync(historyPath(), "utf8").trim().split("\n");
    expect(lines).toHaveLength(HISTORY_MAX_LINES);
    expect(JSON.parse(lines[0]!).managers).toEqual(["m5"]);
    expect(readHistory(1)[0]!.managers).toEqual([`m${HISTORY_MAX_LINES + 4}`]);
    if (process.platform !== "win32") expect(statSync(historyPath()).mode & 0o777).toBe(0o600);
  });

  test("titles name both sides by name and fingerprint, the cause and what moved", () => {
    expect(announceTitle(ev(1))).toBe("Claude connection switched A …aaaa·11111111 → B …bbbb·22222222 (429) · 1 manager, 2 workers");
    expect(announceTitle(ev(1, { kind: "dead", cause: "401" }))).toContain("A …aaaa·11111111 rejected (401); switched to B");
    expect(announceTitle(ev(1, { kind: "all-exhausted", to: null }))).toContain("Every Claude connection is exhausted");
    expect(announceTitle(ev(1, { kind: "all-exhausted", cause: "refused", to: null }))).toBe("Claude connection A …aaaa·11111111 refused the request and no other is free; chats wait · 1 manager, 2 workers");
  });

  test("on a node a job or update notice is filed as done, any other host alert as alert", () => {
    joinRole("office", { id: "p1", name: "laptop" });
    try {
      expect(fileOnNode("node", "Update installed", "v2", () => undefined, true)).toBe("node");
      expect(fileOnNode("node", "Memory is full", "close an app", () => undefined)).toBe("node");
      const db = openNodesDb();
      try {
        expect(db.query("SELECT kind, title, project, managerId FROM outbox ORDER BY rowid").all()).toEqual([
          { kind: "done", title: "Update installed", project: "host", managerId: null },
          { kind: "alert", title: "Memory is full", project: "host", managerId: null },
        ]);
      } finally {
        db.close();
      }
    } finally {
      leaveRole("p1");
    }
  });

  test("off a node there is no report; one failing step never stops the others", () => {
    expect(reportOnNode(ev(1))).toBe(false);
    const seen: string[] = [];
    announce(ev(1), { notify: (t) => void seen.push(`notify ${t}`), log: (l) => void seen.push(`log ${l}`), history: () => { throw new Error("disk full"); }, report: () => (seen.push("report"), true) });
    expect(seen[0]).toBe("log connection switch: writing the history line failed: disk full");
    expect(seen.slice(1, 3)).toEqual([`notify ${announceTitle(ev(1))}`, "report"]);
  });
});

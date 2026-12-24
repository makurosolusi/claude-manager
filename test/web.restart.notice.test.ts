// #456: a restart notice stands at its own time in the chat and never ends a turn that started after it. A page reload reads the
// same host ring twice (GET /api/managers/:id and the socket's snapshot), so the second read must change nothing.
import { describe, expect, test } from "bun:test";
import { emptyView, mergeSnapshot, placeRows, reduceView, systemRows } from "../src/web/components/manager.session.model.tsx";

const NOTE = { type: "system", kind: "host-restart", text: "Host restarted" }; // as the host puts it in the ring: no id, no time
const TURN = [
  { type: "user", uuid: "u3", text: "go on" },
  { type: "message", msgId: "m3", text: "On it.", toolUses: [{ id: "t3", name: "Bash", input: { command: "git push" } }] },
];
const ids = (v: ReturnType<typeof emptyView>) => v.chat.messages.map((m) => (m.role === "notice" ? "note" : m.id));

test("the record's restart row has its newest restart's time and stands before what came after it", () => {
  const now = Date.parse("2026-12-24T10:00:00Z");
  const rows = systemRows({ restarts: ["2026-12-24T09:00:00Z"], exit: null }, 3, [], now);
  const shown = [{ id: "old", ts: "2026-12-24T08:00:00Z" }, { id: "new", at: Date.parse("2026-12-24T09:30:00Z") }];
  expect(placeRows(rows, shown).get("new")).toEqual(rows);
  expect(placeRows(rows, shown.slice(0, 1)).get(null)).toEqual(rows); // nothing newer: it is the last row
});

describe("a restart notice", () => {
  test("the ring read twice keeps the notice first and the turn after it running", () => {
    const once = mergeSnapshot(emptyView(), [NOTE, ...TURN]);
    const twice = mergeSnapshot(once, [NOTE, ...TURN]);
    expect(ids(twice)).toEqual(["note", "u3", "m3"]);
    expect(twice.chat.turn).toBe("running");
    expect(twice.chat.tools.t3!.status).toBe("running");
  });

  test("read after the newer turn already came live, it goes in front of that turn", () => {
    const live = TURN.reduce((v, e) => reduceView(v, e as never), emptyView());
    const v = mergeSnapshot(live, [NOTE, ...TURN]);
    expect(ids(v)).toEqual(["note", "u3", "m3"]);
    expect(v.chat.turn).toBe("running");
  });

  test("a restart the page missed still ends the turn it cut, and is read once", () => {
    const before = mergeSnapshot(emptyView(), TURN);
    const v = mergeSnapshot(mergeSnapshot(before, [NOTE]), [NOTE]);
    expect(ids(v)).toEqual(["u3", "m3", "note"]);
    expect(v.chat.turn).toBe("idle");
    expect(v.chat.tools.t3!.status).toBe("error");
  });

  test("two notes of one resume are each read once", () => {
    const snap = [{ type: "system", kind: "restored", text: "Restored from vault" }, NOTE, ...TURN];
    const twice = mergeSnapshot(mergeSnapshot(emptyView(), snap), snap);
    expect(ids(twice)).toEqual(["note", "note", "u3", "m3"]);
    expect(twice.chat.turn).toBe("running");
  });

  test("a later restart gets its own notice", () => {
    const first = mergeSnapshot(emptyView(), [NOTE, ...TURN]);
    expect(ids(mergeSnapshot(first, [NOTE]))).toEqual(["note", "u3", "m3", "note"]);
  });
});

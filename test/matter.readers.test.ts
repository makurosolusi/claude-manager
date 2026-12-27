import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { titleText } from "../src/control/message.mark.ts";
import { unionOrders } from "../src/policy/carry.ts";
import { ownerMessages } from "../src/policy/state.checkpoint.ts";
import { matterBlock, shortBlock } from "../src/tasks/matter.line.ts";
import { startQuestions } from "../src/tasks/questions.host.ts";
import { addQuestion } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { MID } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

// What each reader of a sent message makes of a "Discuss again" block: the quoted words are never taken as his.
const home = useTempHome();
const block = matterBlock({
  task: null, name: null, state: null, left: 0,
  pieces: [
    { id: "msg_1", mine: true, at: null, kind: "said", text: "zebraorder" },
    { id: "msg_2", mine: false, at: null, kind: "answer", text: "zebraanswer" },
  ],
});
const sent = `${block}does this still happen?`;

describe("a message with a matter block", () => {
  test("is carried over as its header, the quote mark and his words", () => {
    const at = "2026-12-20T08:00:00.000Z";
    const transcript = join(home.home, "t.jsonl");
    writeFileSync(transcript, `${JSON.stringify({ type: "user", uuid: "u1", timestamp: at, message: { role: "user", content: sent } })}\n`);
    const carried = [
      unionOrders([{ uuid: "u2", at: Date.parse(at), text: sent }], [])[0]!.text,
      ownerMessages(transcript, 1)[0]!.text,
    ];
    for (const text of carried) {
      expect(text).toBe(shortBlock(sent));
      expect(text).toContain("does this still happen?");
      expect(text).not.toContain("zebra");
    }
  });

  test("names a chat by his words", () => {
    expect(titleText(sent)).toBe("does this still happen?");
  });

  test("answers no open question, though the same word alone would", () => {
    const db = openTasksDb(join(home.home, "tasks.db"));
    const questions = startQuestions({
      db, log: () => undefined, budgetPaused: () => false,
      reg: { list: () => [], inMessageTurn: () => false, recordExit: () => undefined, send: async () => undefined },
    });
    const ask = (text: string) => addQuestion(db, { managerId: MID, project: "-p", taskId: null, text, recommend: null, options: ["yes", "no"], source: "tool", askedAt: Date.now() });
    const type = (uuid: string, text: string) => questions.typed({ managerId: MID, uuid, text, channel: "web" });
    ask("Ship it?");
    expect(type("u1", "yes")).not.toBeNull();
    ask("Send it?");
    expect(type("u2", `${block}yes`)).toBeNull();
    db.close();
  });
});

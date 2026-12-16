import { expect, test } from "bun:test";
import { nodeTools } from "../src/nodes/nodes.mcp.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { markChannelReady } from "../src/telegram/telegram.milestone.ts";
import { useTempHome } from "./test.home.ts";
import { writeRole } from "./nodes.test.fixture.ts";

useTempHome();
const deps = { managerId: "m1", call: async () => ({}), loadConfig: async () => ({}) as never, project: "/w/app" };
const outboxCount = () => {
  const db = openNodesDb();
  try {
    return db.query<{ n: number }, []>("SELECT count(*) AS n FROM outbox").get()!.n;
  } finally {
    db.close();
  }
};

test("no role record gives no tool", () => {
  expect(nodeTools(deps)).toEqual([]);
});

test("with a role, node_report appends one outbox row and rejects a bad kind", async () => {
  writeRole("noc-1");
  const tools = nodeTools(deps);
  expect(tools.map((t) => t.name)).toEqual(["node_report"]);
  const bad = await tools[0]!.handler({ kind: "nope", title: "x" });
  expect(bad.isError).toBe(true);
  expect(outboxCount()).toBe(0);
  const ok = await tools[0]!.handler({ kind: "blocker", title: "disk full", body: "df says 99%", refs: ["/var"] });
  expect(ok.isError).not.toBe(true);
  expect(outboxCount()).toBe(1);
});

test("node_report queues a milestone with its owner Telegram text; plain progress is not one", async () => {
  writeRole("office");
  const ready = openNodesDb();
  markChannelReady(ready, Date.now()); // this host's paired owner channel just polled
  ready.close();
  const [tool] = nodeTools(deps);
  await tool!.handler({ kind: "progress", title: "worker 2 started" });
  await tool!.handler({ kind: "progress", title: "wave 4 installed", milestone: true, telegram: "Wave 4 sudah terpasang di office.\nCoba: Browser > New browser." });
  const db = openNodesDb();
  try {
    expect(db.query<{ text: string }, []>("SELECT text FROM tgMilestones").all()).toEqual([{ text: "Wave 4 sudah terpasang di office.\nCoba: Browser > New browser." }]);
  } finally {
    db.close();
  }
});

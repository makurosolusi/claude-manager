import { expect, test } from "bun:test";
import { nodeTools } from "../src/nodes/nodes.mcp.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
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

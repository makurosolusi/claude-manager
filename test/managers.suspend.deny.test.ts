import { afterEach, expect, test } from "bun:test";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Order point (1): on an unattended node a tool prompt is denied automatically. The deny goes back to the child as a
// tool result and the session carries on: it is never suspended, and no approval is left for a person.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

test("an automatic deny on an unattended node does not suspend the session", async () => {
  writeRole("noc-1");
  const s = setup({ fixture: "permission-deny" });
  const m = await s.reg.start({ cwd: projectIn(home.home, "proj"), prompt: "run git status" });
  const end = await s.turnEnd(); // the fake exits 2 instead when the answer isn't a deny
  expect(s.events.find((e) => e.type === "resolved")).toMatchObject({ decision: "away", by: "away" });
  expect(s.events.some((e) => e.type === "approval")).toBe(false);
  expect(end).toMatchObject({ isError: false });
  expect(end.type === "turn_end" && end.cut).toBeFalsy(); // nobody interrupted it
  const rec = one(s.reg, m.id);
  expect(rec.status).toBe("waiting");
  expect(rec.pid).not.toBeNull();
  expect(rec.exit).toBeNull();
  expect(s.events.some((e) => e.type === "status" && e.status === "suspended")).toBe(false);
});

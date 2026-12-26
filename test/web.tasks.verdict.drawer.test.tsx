import { afterEach, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { giveTask } from "../src/web/components/tasks.attention.tsx";
import * as client from "../src/web/lib/tasks.client.ts";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const managers = [{ id: "m1", callName: "Rafi" }, { id: "m2", callName: "Sari" }] as ManagerRow[];
const spies: ReturnType<typeof spyOn>[] = [];
afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));

test("Give says who was told, and Undo takes the task back and puts a backlog task back", async () => {
  const assign = spyOn(client, "assignTask").mockImplementation(async () => ({ task: {} as never, was: { status: "backlog" } }));
  spies.push(assign);
  const n = await giveTask({ id: 2 }, "m1", null, managers);
  expect(n.text).toBe("Rafi was told.");
  await n.undo!();
  expect(assign.mock.calls).toEqual([[2, "m1", null], [2, null, "m1", "backlog"]]);
});

test("asking the same manager again has nothing to undo", async () => {
  spies.push(spyOn(client, "assignTask").mockImplementation(async () => ({ task: {} as never })));
  expect((await giveTask({ id: 2 }, "m1", "m1", managers)).undo).toBeUndefined();
});

test("a 409 names who has the task now", async () => {
  spies.push(
    spyOn(client, "assignTask").mockImplementation(async () => { throw new ApiWriteError("POST", "/api/tasks/2/assign", 409, "moved"); }),
    spyOn(client, "fetchTask").mockImplementation(async () => ({ task: { managerId: "m2" } }) as never),
  );
  expect(await giveTask({ id: 2 }, "m1", null, managers)).toMatchObject({ tone: "danger", text: "Someone already gave this to Sari." });
});

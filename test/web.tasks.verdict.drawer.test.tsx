import { afterEach, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { giveTask } from "../src/web/components/tasks.attention.tsx";
import * as client from "../src/web/lib/tasks.client.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const managers = [{ id: "m1", callName: "Rafi" }, { id: "m2", callName: "Sari" }] as ManagerRow[];
const spies: ReturnType<typeof spyOn>[] = [];
afterEach(() => { setCurrentLang("en"); spies.splice(0).forEach((s) => s.mockRestore()); });

test("a manager paused by its budget is said to read it later; a lifted pause is not", async () => {
  spies.push(spyOn(client, "assignTask").mockImplementation(async () => ({ task: {} as never })));
  const stopped = (exit: object) => [{ id: "m1", callName: "Rafi", exit }] as unknown as ManagerRow[];
  expect((await giveTask({ id: 2 }, "m1", null, stopped({ reason: "budget" }))).text).toBe("Given to Rafi. Rafi reads it when it goes on.");
  expect((await giveTask({ id: 2 }, "m1", null, stopped({ reason: "budget", lifted: true }))).text).toBe("Given to Rafi.");
  setCurrentLang("id");
  expect((await giveTask({ id: 2 }, "m1", "m1", stopped({ reason: "budget" }))).text).toBe("Diserahkan lagi ke Rafi. Rafi membacanya saat lanjut lagi.");
});

test("Give says only that it is given, and Undo takes the task back and puts a backlog task back", async () => {
  const assign = spyOn(client, "assignTask").mockImplementation(async () => ({ task: {} as never, was: { status: "backlog" } }));
  spies.push(assign);
  const n = await giveTask({ id: 2 }, "m1", null, managers);
  expect(n.text).toBe("Given to Rafi.");
  await n.undo!();
  expect(assign.mock.calls).toEqual([[2, "m1", null], [2, null, "m1", "backlog"]]);
});

test("asking the same manager again has nothing to undo", async () => {
  spies.push(spyOn(client, "assignTask").mockImplementation(async () => ({ task: {} as never })));
  const n = await giveTask({ id: 2 }, "m1", "m1", managers);
  expect([n.text, n.undo]).toEqual(["Given to Rafi again.", undefined]);
});

test("a 409 names who has the task now", async () => {
  spies.push(
    spyOn(client, "assignTask").mockImplementation(async () => { throw new ApiWriteError("POST", "/api/tasks/2/assign", 409, "moved"); }),
    spyOn(client, "fetchTask").mockImplementation(async () => ({ task: { managerId: "m2" } }) as never),
  );
  expect(await giveTask({ id: 2 }, "m1", null, managers)).toMatchObject({ tone: "danger", text: "Someone already gave this to Sari." });
});

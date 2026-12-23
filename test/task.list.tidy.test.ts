import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tidyTaskLists } from "../src/host/task.list.tidy.ts";
import { useTempHome } from "./test.home.ts";

describe("tidying a chat's finished tasks", () => {
  const home = useTempHome();
  const log: string[] = [];
  let config: string;
  let before: string | undefined;
  beforeEach(() => {
    log.length = 0;
    before = process.env.CLAUDE_CONFIG_DIR;
    config = join(home.home, "config");
    process.env.CLAUDE_CONFIG_DIR = config;
  });
  afterEach(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  });

  const HOUR = 60 * 60_000;
  const list = (session: string) => join(config, "tasks", session);
  const moved = (session: string) => join(config, "tasks-done", session);
  function task(session: string, id: number, status: string, ageMs = 2 * HOUR, extra: object = {}) {
    mkdirSync(list(session), { recursive: true });
    const path = join(list(session), `${id}.json`);
    writeFileSync(path, JSON.stringify({ id: String(id), status, ...extra }));
    const at = new Date(Date.now() - ageMs);
    utimesSync(path, at, at);
  }
  const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
  const tidy = (...sessions: string[]) => tidyTaskLists(sessions, (l) => log.push(l));

  test("moves only old completed files, keeping the highest number", async () => {
    task("s1", 1, "completed");
    task("s1", 2, "pending");
    task("s1", 3, "in_progress");
    task("s1", 4, "completed", HOUR / 2);
    task("s1", 5, "completed");
    task("s1", 10, "completed");
    writeFileSync(join(list("s1"), ".highwatermark"), "10");
    await tidy("s1");
    expect(files(list("s1"))).toEqual([".highwatermark", "10.json", "2.json", "3.json", "4.json"]);
    expect(files(moved("s1"))).toEqual(["1.json", "5.json"]);
    expect(log).toEqual([]);
  });

  test("a finished task that an open one still names as blocker stays", async () => {
    task("s1", 1, "completed");
    task("s1", 2, "pending", 0, { blockedBy: ["1"] });
    await tidy("s1");
    expect(files(list("s1"))).toEqual(["1.json", "2.json"]);
  });

  test("only the given chats; one without a list is fine; an id that leaves the folder is ignored", async () => {
    task("s2", 1, "completed");
    task("s2", 2, "completed");
    await tidy("none", "../tasks/s2");
    expect(files(list("s2"))).toEqual(["1.json", "2.json"]);
    expect(log).toEqual([]);
  });

  test("a list that can't be read is left whole and said once; the others are still tidied", async () => {
    task("bad", 1, "completed");
    task("bad", 2, "completed");
    writeFileSync(join(list("bad"), "3.json"), "{ broken");
    task("good", 1, "completed");
    task("good", 2, "completed");
    await tidy("bad", "good");
    await tidy("bad", "good");
    expect(files(list("bad"))).toEqual(["1.json", "2.json", "3.json"]);
    expect(files(moved("good"))).toEqual(["1.json"]);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("bad");
  });
});

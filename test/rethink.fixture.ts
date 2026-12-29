import type { Database } from "bun:sqlite";
import { capture } from "../src/tasks/tasks.inbox.ts";
import { upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { MID } from "./tasks.fixture.ts";

// Shared by the tests of the rethink host, command and hook: a request that goes round in circles, and a good note. test-only

const H = 3600_000;
const DAY = 24 * H;

/** A request with a step, two finished rounds and his "still wrong" after each; ids of both. */
export function loopedRequest(db: Database, now: number, project = "-tmp-proj", cwd = "/tmp/proj"): { top: number; step: number } {
  const add = (title: string, parentId?: number) => upsertTask(db, { project, cwd, managerId: MID, title, source: "owner", ...(parentId ? { parentId } : {}) }, "owner:loopback", now - 10 * H).task.id;
  const top = add("Web page in the window");
  const step = add("Draw the page", top);
  for (const [i, words] of ["masih belum muncul", "tetap tidak muncul juga"].entries()) {
    const at = now - (8 - 3 * i) * H;
    const key = crypto.randomUUID();
    upsertRun(db, { managerId: MID, runKey: key, taskId: step, agentId: null, name: null, role: "coder", model: "opus", wstatus: "done", link: "explicit", rid: null, startedAt: at - H });
    db.run("UPDATE task_runs SET ended_at = ?, outcome = 'verified' WHERE run_key = ?", [at, key]);
    const id = capture(db, { managerId: MID, project, cwd, uuid: crypto.randomUUID(), text: words, channel: "web" }, at + H).id!;
    db.run("UPDATE task_inbox SET state = 'filed', task_id = ? WHERE id = ?", [top, id]);
  }
  return { top, step };
}

export const LINKS = ["https://developer.apple.com/docs/a", "https://webkit.org/b/1", "https://news.example.co.uk/x"];
const WAYS = [
  "1. Use the agent's own browser | chance: 60 % | cost: 1 h | cheapest proof: open one page and scroll it",
  "2. Keep the window awake | chance: 30 % | cost: 2 h | cheapest proof: a flag and a clock",
  "3. Send the page as text | unusual | chance: 20 % | cost: 1 d | cheapest proof: one page as text",
];

/** A note that passes every check; `ways` keeps only the first of them. */
export function noteText(now: number, ways = 3): string {
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const says = ["a hidden window stops drawing", "a flag keeps it going", "others left the window out"];
  return ["# Rethink T-1: Web page", "## What he still sees", "- it does not show", "## What was tried", "- something",
    "## Why those tries did not cure it", "Every try only moved the scroll code, while the page itself was never the one being drawn.",
    "## Root cause now", "The page is drawn by a window behind, and macOS stops drawing it there after a while.",
    "## New from the internet", ...LINKS.map((l, i) => `- ${day(20 + i * 20)} ${l}: ${says[i]}`),
    "## Ways", ...WAYS.slice(0, ways),
    "## First trial", "Way: 1", "Works when: a hidden page scrolls to its end", "Stop when: 2 tries or 1 hour"].join("\n");
}

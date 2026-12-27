// "Try it now" on the sentence card: the sheet drawn for real, the writes held until a test answers them and the run read
// from what the test says the server has. The 2 s between reads is shortened here.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { START_WAIT_MS, TRIAL_POLL_MS } from "../src/web/components/job.ask.trial.tsx";
import { JobSheet, type JobDone } from "../src/web/components/job.form.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { AskCheck } from "../src/jobs/job.types.ts";
import { installTinyDom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

interface Call { method: string; path: string; body: Record<string, unknown>; answer: (data: unknown, status?: number) => void }
let calls: Call[] = [];
let reads = 0;
/** What the next read of the runs gets: the items, or a failure. */
let runs: () => Response = () => Response.json({ items: [], left: 0 });
let restore = () => {};
let unstub = () => {};
let root: Root;
let box: HTMLElement;
let done: JobDone[] = [];
const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;

beforeAll(() => {
  restore = installTinyDom();
  unstub = stubDialog();
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => realTimeout(fn, ms === TRIAL_POLL_MS ? 5 : ms, ...(args as []))) as typeof setTimeout;
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/session") return Promise.resolve(Response.json({ token: "test-only", readOnly: false }));
    if (path === "/api/claude/projects") return Promise.resolve(Response.json([]));
    if (path === "/api/claude/auth") return Promise.resolve(Response.json({ state: "signed-out", login: { state: "idle" } }));
    if (path.endsWith("/runs")) {
      reads++;
      return Promise.resolve(runs());
    }
    if (!init?.method || init.method === "GET") return Promise.resolve(Response.json({ items: [], tiers: {} }));
    return new Promise<Response>((resolve) => calls.push({
      method: init.method!, path, body: init.body ? JSON.parse(String(init.body)) : {},
      answer: (data, status = 200) => resolve(Response.json(data, { status })),
    }));
  }) as typeof fetch;
});
beforeEach(() => {
  calls = [];
  done = [];
  reads = 0;
  runs = () => Response.json({ items: [], left: 0 });
  resetSession();
});
afterEach(async () => {
  flushSync(() => root.unmount());
  await Bun.sleep(5);
  resetStore();
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20);
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realTimeout;
  unstub();
  restore();
});

const settle = async () => { await Bun.sleep(30); flushSync(() => {}); };
/** Waits for what reads at 5 ms bring: a fixed pause is too short on a loaded machine. */
const until = async (met: () => boolean) => {
  const end = Date.now() + 2000;
  while (!met() && Date.now() < end) {
    await Bun.sleep(1);
    flushSync(() => {});
  }
};
const sheet = (open: boolean) => <JobSheet open={open} usedProjects={[]} onDone={(d) => done.push(d)} onClose={() => {}} />;

type Node = { nodeName: string; childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null };
const all = (name: string, n = box as unknown as Node): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(name, c))];
type Props = { disabled?: boolean; onChange: (e: object) => void; onKeyDown: (e: object) => void };
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as Props;
const click = async (label: string) => { press(box, label); await settle(); };
const text = () => box.textContent!;
const button = (label: string) => all("BUTTON").find((b) => b.textContent === label);
const disabled = (label: string) => !!propsOf(button(label)!).disabled;
const sent = () => calls.map((c) => `${c.method} ${c.path.replace("/api/jobs", "")}`);
const last = () => calls.at(-1)!;

const CHECKS: AskCheck[] = [{ need: "claude", ok: true }, { need: "telegram", ok: true }];
const type = async (sentence: string) => {
  propsOf(all("TEXTAREA")[0]!).onChange({ target: { value: sentence } });
  await settle();
  propsOf(all("TEXTAREA")[0]!).onKeyDown({ key: "Enter", shiftKey: false, nativeEvent: {}, preventDefault() {} });
  await settle();
};
/** The sheet with a read card in it; `calls` then holds only what comes after. */
async function draw(checks = CHECKS) {
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root.render(sheet(true)));
  await settle();
  await type("news every morning");
  last().answer({ reading: { title: "News digest", schedule: { at: "07:00", tz: "UTC" }, deliver: "telegram", needs: [], project: "" }, checks });
  await settle();
  calls = [];
}

const job = { id: "j7", type: "ask", title: "News digest", brief: "news every morning" };
const run = (more: object = {}) => ({ id: "r1", jobId: "j7", n: 1, managerId: "", startedAt: "2026-12-27T07:00:00Z", endedAt: "2026-12-27T07:00:12Z", status: "ok", answer: true, sent: "queued", text: "Five news at https://example.test/a", ...more });
const serve = (...items: object[]) => { runs = () => Response.json({ items, left: 0 }); };
/** Presses Try and answers the job as started. */
async function tryNow(label = "Try it now") {
  await click(label);
  last().answer({ job, ran: true });
  await settle();
}

test("1: a try makes one unsaved job, counts, then shows the answer and that it was sent", async () => {
  await draw();
  await click("Try it now");
  expect(sent()).toEqual(["POST "]);
  expect(last().body).toMatchObject({ type: "ask", trial: true, brief: "news every morning" });
  expect(text()).toContain("Working on it…");
  expect(disabled("Save")).toBe(true);
  expect(disabled("Try it now")).toBe(true);
  serve(run({ status: "running", endedAt: undefined, sent: undefined, text: undefined }));
  last().answer({ job, ran: true });
  await settle();
  expect(text()).toContain("Working on it…");
  expect(reads).toBeGreaterThan(0);
  serve(run());
  await settle();
  expect(text()).not.toContain("Working on it…");
  expect(text()).toContain("Five news at https://example.test/a");
  expect(all("A").map((a) => a.getAttribute!("href"))).toContain("https://example.test/a");
  expect(text()).toContain("Sent to your Telegram");
  expect(text()).toContain("Took 12s");
  expect(disabled("Save")).toBe(false);
  expect(button("Discard")).toBeDefined();
  const after = reads;
  await settle();
  expect(reads).toBe(after);
});

test("an answer not yet sent is read on, and never called sent", async () => {
  await draw();
  serve(run({ sent: undefined }));
  await tryNow();
  expect(text()).toContain("Waiting to be sent to your Telegram");
  expect(text()).not.toContain("Sent to your Telegram");
  serve(run({ sent: "off" }));
  await settle();
  expect(text()).toContain("Not sent: Telegram is not linked yet");
  expect(text()).not.toContain("Sent to your Telegram");
});

test("2: a failed or timed-out run says why, and Try again and Save stay", async () => {
  await draw();
  serve(run({ status: "timeout", summary: "timed out after 5 min without a report", answer: undefined, sent: undefined, text: undefined }));
  await tryNow();
  expect(text()).toContain("It did not work. Timed out after 5 min without a report");
  expect(disabled("Try again")).toBe(false);
  expect(disabled("Save")).toBe(false);
});

test("2b: an Indonesian card says the host's reason in Indonesian", async () => {
  setCurrentLang("id");
  await draw();
  serve(run({ status: "failed", summary: "Claude is not signed in", answer: undefined, sent: undefined, text: undefined }));
  await tryNow("Coba sekarang");
  expect(text()).toContain("Belum berhasil. Claude belum masuk ke akun");
});

test("3: a run that did not start shows the note and nothing is counted or read", async () => {
  await draw();
  await click("Try it now");
  last().answer({ job, ran: false, note: "runs once the host is running" });
  await settle();
  expect(text()).toContain("Not started: runs once the host is running.");
  expect(text()).not.toContain("Working on it…");
  expect(reads).toBe(0);
});

test("4: two presses make one job and one run", async () => {
  await draw();
  press(box, "Try it now");
  press(box, "Try it now");
  await settle();
  expect(sent()).toEqual(["POST "]);
  serve(run());
  last().answer({ job, ran: true });
  await settle();
  press(box, "Try again");
  press(box, "Try again");
  await settle();
  expect(sent()).toEqual(["POST ", "POST /j7/run"]);
});

test("5: a changed chip marks the answer as older; Try again patches once, runs, and waits for the new run", async () => {
  await draw();
  serve(run());
  await tryNow();
  await click("in this app");
  last().answer({ checks: CHECKS });
  await settle();
  expect(text()).toContain("From before your change");
  calls = [];
  await click("Try again");
  expect(sent()).toEqual(["PATCH /j7"]);
  expect(last().body).toEqual({ deliver: "app" });
  last().answer({ job });
  await settle();
  expect(sent()).toEqual(["PATCH /j7", "POST /j7/run"]);
  last().answer({ job, ran: true });
  await settle();
  expect(text()).toContain("Working on it…"); // the old run is not taken for the new one
  serve(run({ id: "r2", sent: undefined, text: "Newer" }));
  await settle();
  expect(text()).toContain("Newer");
  expect(text()).not.toContain("From before your change");
  expect(text()).toContain("this answer stays in this app");
});

test("6: Save after a try patches what changed, saves the same job and says the usual thing", async () => {
  await draw();
  serve(run());
  await tryNow();
  await click("in this app");
  last().answer({ checks: CHECKS });
  await settle();
  calls = [];
  await click("Save");
  expect(sent()).toEqual(["PATCH /j7"]);
  last().answer({ job });
  await settle();
  expect(sent()).toEqual(["PATCH /j7", "POST /j7/save"]);
  last().answer({ job: { ...job, nextDueAt: new Date(Date.now() + 86_400_000).toISOString() } });
  await settle();
  expect(done).toHaveLength(1);
  expect(done[0]!.said).toStartWith("Saved. Runs ");
});

test("7: closing while it runs stops the reads and deletes nothing", async () => {
  await draw();
  await tryNow();
  expect(reads).toBeGreaterThan(0);
  flushSync(() => root.render(sheet(false)));
  await settle();
  const after = reads;
  await settle();
  expect(reads).toBe(after);
  expect(sent()).toEqual(["POST "]);
});

test("8: one failed read goes on; three in a row say so, and Try again reads without a second run", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  await draw();
  let failed = 0;
  runs = () => (++failed === 1 ? Response.json({ error: "boom" }, { status: 500 }) : Response.json({ items: [run()], left: 0 }));
  await tryNow();
  await until(() => text().includes("Five news"));
  expect(text()).toContain("Five news");
  runs = () => Response.json({ error: "boom" }, { status: 500 });
  reads = 0;
  await click("Try again");
  last().answer({ job, ran: true });
  await until(() => text().includes("The result can't be read right now."));
  expect(text()).toContain("The result can't be read right now.");
  expect(reads).toBe(3);
  calls = [];
  serve(run({ id: "r2", text: "Second answer" }));
  await click("Try again");
  await until(() => text().includes("Second answer"));
  expect(sent()).toEqual([]);
  expect(text()).toContain("Second answer");
  warn.mockRestore();
});

test("a run that never shows is cancelled after a minute, and only then said not to have started", async () => {
  await draw();
  await tryNow();
  expect(text()).toContain("Working on it…");
  calls = [];
  const later = spyOn(Date, "now").mockReturnValue(Date.now() + START_WAIT_MS);
  await until(() => calls.length > 0);
  expect(sent()).toEqual(["POST /j7/cancel"]);
  expect(text()).not.toContain("It did not start.");
  last().answer({ job, cancelled: true });
  await until(() => !text().includes("Working on it…"));
  later.mockRestore();
  expect(text()).toContain("It did not start.");
  expect(disabled("Try again")).toBe(false);
});

test("a run that started just before the cancel is waited for, and the cancel is asked once", async () => {
  await draw();
  await tryNow();
  calls = [];
  const later = spyOn(Date, "now").mockReturnValue(Date.now() + START_WAIT_MS);
  await until(() => calls.length > 0);
  last().answer({ job, cancelled: false });
  await settle();
  expect(text()).toContain("Working on it…");
  expect(sent()).toEqual(["POST /j7/cancel"]);
  serve(run());
  await until(() => text().includes("Five news"));
  later.mockRestore();
  expect(text()).toContain("Five news");
});

test("9: a long answer scrolls inside its box, and an empty one is said", async () => {
  await draw();
  serve(run({ text: "line\n".repeat(400) }));
  await tryNow();
  expect(text()).toContain("line\nline");
  const answer = all("DIV").find((d) => d.getAttribute!("data-answer") !== null)!;
  expect(answer.getAttribute!("class")).toMatch(/max-h-\[60vh\].*overflow-y-auto/);
  expect(answer.textContent).toBe("line\n".repeat(400));
  serve(run({ id: "r2", answer: undefined, sent: undefined, text: undefined }));
  await tryNow("Try again");
  expect(text()).toContain("It gave no answer");
  expect(text()).not.toContain("Waiting to be sent");
});

test("10: a hidden answer (privacy mode) is said to be hidden, with its delivery", async () => {
  await draw();
  serve(run({ text: undefined }));
  await tryNow();
  expect(text()).toContain("The answer is hidden here.");
  expect(text()).toContain("Sent to your Telegram");
});

test("Discard deletes the tried job and the card; the sentence stays", async () => {
  await draw();
  serve(run());
  await tryNow();
  calls = [];
  await click("Discard");
  expect(sent()).toEqual(["DELETE /j7"]);
  last().answer({ job });
  await settle();
  expect(button("Save")).toBeUndefined();
  expect((propsOf(all("TEXTAREA")[0]!) as unknown as { value: string }).value).toBe("news every morning");
});

test("a newly read sentence deletes the old tried job first; the next try makes a new one", async () => {
  await draw();
  serve(run());
  await tryNow();
  calls = [];
  await type("news every evening");
  last().answer({ reading: { title: "Evening", schedule: { at: "19:00", tz: "UTC" }, deliver: "telegram", needs: [], project: "" }, checks: CHECKS });
  await settle();
  expect(sent()).toEqual(["POST /read", "DELETE /j7"]);
  expect(text()).not.toContain("Five news");
  expect(button("Try it now")).toBeDefined();
});

test("Try is off without Claude, on with only Telegram missing, and speaks Indonesian", async () => {
  await draw([{ need: "claude", ok: false }]);
  expect(disabled("Try it now")).toBe(true);
  flushSync(() => root.unmount());
  setCurrentLang("id");
  await draw([{ need: "claude", ok: true }, { need: "telegram", ok: false }]);
  expect(disabled("Coba sekarang")).toBe(false);
});

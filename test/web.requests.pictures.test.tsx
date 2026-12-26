import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { putBlob, recordRows } from "../src/attachments/attachments.store.ts";
import { requestDetail } from "../src/board/requests.host.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import type { Journey } from "../src/board/journey.types.ts";
import { bare, RequestDetails } from "../src/web/components/requests.details.tsx";
import { sayText } from "../src/web/lib/requests.words.ts";
import { useTempHome } from "./test.home.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// T-1804: "ini gambarnya tidak muncul ketika myrequest aku klik itemnya". A picture on a request shows in its window.

const home = useTempHome();
const SHA = "a".repeat(64);
const MANAGER = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only
const realFetch = globalThis.fetch;
let restore = () => {};
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); globalThis.fetch = realFetch; restore(); });

type Node = { nodeName: string; textContent: string; childNodes: Node[] };
const all = (n: Node, name: string): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(c, name))];

test("a request with one attached picture shows it in its window, with no raw mark", async () => {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const text = "[Gambar 1] ini gambarnya tidak muncul";
  const id = capture(db, { managerId: MANAGER, project: "-p", cwd: "/p", uuid: "msg-1", text, channel: "web" }, NOW).id!;
  const task = fileRows({ db, now: () => NOW }, { ids: [id], action: "task", title: "Show the picture", force: true, by: "manager:test" }).task!;
  putBlob(SHA, new Uint8Array([1, 2, 3]));
  recordRows([{ uuid: "msg-1", idx: 0, manager_id: MANAGER, session_id: MANAGER, kind: "user", sha: SHA, mime: "image/png", name: null, bytes: 3, by: "owner", at: NOW }]);

  const detail = requestDetail(db, () => null, task.id, NOW);
  globalThis.fetch = (async () => Response.json(detail)) as unknown as typeof fetch;
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(<RequestDetails row={{ id: task.id, title: task.title, state: "next" }} hidePaths now={NOW} />));
  await Bun.sleep(20);
  flushSync(() => {});

  expect(all(box as unknown as Node, "IMG")).toHaveLength(1);
  expect(box.textContent).not.toContain("[Gambar 1]");
  flushSync(() => root.unmount());
});

test("source guard: his words on a request are printed only by the picture-aware part", async () => {
  const dir = join(import.meta.dir, "..", "src", "web", "components");
  const raw: string[] = [];
  for await (const file of new Bun.Glob("*.tsx").scan(dir)) {
    const source = await Bun.file(join(dir, file)).text();
    // A request's messages go to `Asked`, which prints through `SaidWords`; the journey's copy of his words loses its marks.
    if (file !== "requests.said.tsx" && /taskText\(m\.text|\{m\.text\}/.test(source) && /RequestDetail|readDetail/.test(source)) raw.push(`${file}: message text`);
    if (/\bj\.asked\)/.test(source.replaceAll("withoutMarks(j.asked)", ""))) raw.push(`${file}: journey.asked`);
  }
  expect(raw).toEqual([]);
  expect(await Bun.file(join(dir, "requests.details.tsx")).text()).toContain("<SaidWords ");
});

test("the history names the event only", () => {
  const event = { at: NOW, text: "Done: Show it", tone: "success" as const, say: { key: "done", what: "Show it" } };
  const [named] = bare({ title: "Show it", steps: [], events: [event] } as unknown as Journey).events;
  expect(sayText(named!)).toBe("Done");
  expect(sayText({ ...event, say: { key: "started", who: "Builder", what: "" } })).toBe("Builder started");
});

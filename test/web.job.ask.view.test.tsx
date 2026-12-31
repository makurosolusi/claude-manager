// "New job" as one sentence: the sheet drawn for real, with the server's answers held until a test lets them go.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { JobSheet, type JobDone } from "../src/web/components/job.form.tsx";
import { JobsEmpty } from "../src/web/components/job.empty.tsx";
import { spanPanel } from "../src/web/components/job.picker.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import type { AskStart } from "../src/web/lib/job.ask.ts";
import type { JobForm } from "../src/web/lib/job.form.model.ts";
import { savedText } from "../src/web/lib/job.when.words.ts";
import type { JobView } from "../src/web/lib/jobs.client.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { AskCheck } from "../src/jobs/job.types.ts";
import { installTinyDom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

interface Call { method: string; path: string; body: Record<string, unknown>; answer: (data: unknown, status?: number) => void; drop: () => void }
let calls: Call[] = [];
const SHOP = [{ cwd: "/work/shop", path_display: "~/work/shop", name: "shop" }];
let projects: object[] = SHOP;
const focus: (() => void)[] = [];
const kept = new Map<string, string>();
let restore = () => {};
let unstub = () => {};
let root: Root;
let box: HTMLElement;
let done: JobDone[] = [];
let closed = 0;
const realFetch = globalThis.fetch;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");

beforeAll(() => {
  restore = installTinyDom();
  unstub = stubDialog();
  const win = window as unknown as { addEventListener: (n: string, fn: () => void) => void; removeEventListener: (n: string, fn: () => void) => void };
  win.addEventListener = (n, fn) => { if (n === "focus") focus.push(fn); };
  win.removeEventListener = (n, fn) => { if (n === "focus" && focus.includes(fn)) focus.splice(focus.indexOf(fn), 1); };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k),
  } });
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/session") return Promise.resolve(Response.json({ token: "test-only", readOnly: false }));
    if (path === "/api/claude/projects") return Promise.resolve(Response.json(projects));
    if (path === "/api/claude/auth") return Promise.resolve(Response.json({ state: "signed-out", login: { state: "idle" } }));
    if (!init?.method || init.method === "GET") return Promise.resolve(Response.json({ items: [], tiers: {} }));
    return new Promise<Response>((resolve, reject) => calls.push({
      method: init.method!, path, body: JSON.parse(String(init.body)),
      answer: (data, status = 200) => resolve(Response.json(data, { status })),
      drop: () => reject(new TypeError("offline")),
    }));
  }) as typeof fetch;
});
beforeEach(() => {
  calls = [];
  projects = SHOP;
  done = [];
  closed = 0;
  kept.clear();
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
  if (realStorage) Object.defineProperty(globalThis, "sessionStorage", realStorage);
  else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  unstub();
  restore();
});

const settle = async () => { await Bun.sleep(10); flushSync(() => {}); };
const open = async (initial?: Partial<JobForm>, editing?: JobView, isOpen = true, start?: AskStart) => {
  box ??= tinyBox();
  flushSync(() => root.render(<JobSheet open={isOpen} initial={initial} start={start} editing={editing} usedProjects={[]} onDone={(d) => done.push(d)} onClose={() => closed++} />));
  await settle();
};
const draw = async (initial?: Partial<JobForm>, editing?: JobView, start?: AskStart) => {
  box = tinyBox();
  root = createRoot(box);
  await open(initial, editing, true, start);
};

type Node = { nodeName: string; childNodes: Node[]; textContent: string };
const all = (name: string, n = box as unknown as Node): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(name, c))];
type Props = { value?: string; disabled?: boolean; onChange: (e: object) => void; onKeyDown: (e: object) => void; onClick?: () => void };
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as Props;
const textarea = () => propsOf(all("TEXTAREA")[0]!);
const type = async (value: string) => { textarea().onChange({ target: { value } }); await settle(); };
const enter = async () => { textarea().onKeyDown({ key: "Enter", shiftKey: false, nativeEvent: {}, preventDefault() {} }); await settle(); };
const click = async (label: string) => { press(box, label); await settle(); };
const text = () => box.textContent!;
const button = (label: string) => all("BUTTON").find((b) => b.textContent === label);
const saveDisabled = () => !!propsOf(button("Save")!).disabled;
const to = (path: string) => calls.filter((c) => c.path === `/api/jobs${path}`);

const READY: AskCheck[] = [{ need: "claude", ok: true }, { need: "telegram", ok: true }];
const UNLINKED: AskCheck[] = [{ need: "claude", ok: true }, { need: "telegram", ok: false }];
const answerOf = (title: string, checks = READY) => ({ reading: { title, schedule: { at: "07:00", tz: "UTC" }, deliver: "telegram", needs: [], project: "" }, checks });
const readCard = async (sentence: string, checks = READY) => {
  await type(sentence);
  await enter();
  to("/read").at(-1)!.answer(answerOf("News digest", checks));
  await settle();
};

test("1: an empty start or a brief opens the box, and nothing is read by itself", async () => {
  kept.set("cm.jobs.ask", "kept from before");
  await draw({});
  expect(textarea().value).toBe("kept from before");
  await open({}, undefined, false);
  await open({ brief: "news every morning" });
  expect(textarea().value).toBe("news every morning");
  expect(calls).toEqual([]);
});

test("a box that opens with a sentence has the caret after it", async () => {
  const at: number[][] = [];
  let focused = 0;
  const field = { value: "news every morning", focus: () => void focused++, setSelectionRange: (a: number, b: number) => void at.push([a, b]) };
  const find = spyOn(document, "getElementById").mockImplementation((id) => (id === "job-sentence" ? (field as unknown as HTMLElement) : null));
  try {
    await draw({ brief: field.value });
    await Bun.sleep(30); // the focus waits one frame
  } finally {
    find.mockRestore();
  }
  expect(focused).toBe(1);
  expect(at).toEqual([[18, 18]]);
});

test("2: editing an older type, an agent, a loop or a Telegram message open today's form", async () => {
  const job = { id: "j1", type: "schedule",agent: "", project: "", brief: "x", caps: { maxRuns: 1, maxRuntimeMin: 1, usdPerDay: 1, failPause: 1 }, expiresAt: "2027-01-01T00:00:00Z" } as unknown as JobView;
  for (const [initial, editing] of [[{ agent: "coder" }], [{ type: "loop" }], [{ type: "telegram" }], [undefined, job]] as const) {
    await draw(initial, editing);
    expect(all("FORM")).toHaveLength(1);
    expect(text()).not.toContain("What do you want, and when?");
    expect(text()).not.toContain("Write one sentence instead");
    flushSync(() => root.unmount());
  }
  await draw();
});

test("3 and 4: Enter shows the reading line then the card, and only the newest sentence's answer counts", async () => {
  await draw();
  await type("first sentence");
  await enter();
  await enter(); // twice: one request
  expect(to("/read")).toHaveLength(1);
  expect(text()).toContain("Reading your sentence…");
  expect(textarea().disabled).toBeUndefined();
  await type("second sentence");
  await enter();
  to("/read")[1]!.answer(answerOf("Second card"));
  await settle();
  to("/read")[0]!.answer(answerOf("First card"));
  await settle();
  expect(text()).toContain("Second card");
  expect(text()).not.toContain("First card");
  expect(text()).not.toContain("Reading your sentence…");
});

test("5: a changed sentence makes the card pale and unsaveable; typed back, it is normal again", async () => {
  await draw();
  await readCard("news every morning");
  expect(saveDisabled()).toBe(false);
  await type("news every evening");
  expect(saveDisabled()).toBe(true);
  expect(button("Read again")).toBeDefined();
  await type("news every morning");
  expect(saveDisabled()).toBe(false);
  expect(button("Read again")).toBeUndefined();
});

test("6: what can't be done is said, with the nearest sentence as one button and no Save", async () => {
  await draw();
  await type("send it to WhatsApp");
  await enter();
  to("/read")[0]!.answer({ reading: { cannot: { what: "WhatsApp is not possible.", nearest: "send it to my Telegram" } }, checks: [] });
  await settle();
  expect(text()).toContain("WhatsApp is not possible.");
  expect(button("Save")).toBeUndefined();
  await click("send it to my Telegram");
  expect(textarea().value).toBe("send it to my Telegram");
  expect(to("/read")[1]!.body).toEqual({ text: "send it to my Telegram" });
});

test("7: a failed reading keeps the sentence and offers to try again or set the details", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  await draw();
  await type("news every morning");
  await enter();
  to("/read")[0]!.drop();
  await settle();
  expect(text()).toContain("claude-manager can't be reached");
  await click("Try again");
  to("/read")[1]!.answer({ error: "Claude could not read this sentence. Try again." }, 502);
  await settle();
  to("/check")[0]!.answer({ checks: [{ need: "claude", ok: false }] });
  await settle();
  expect(text()).toContain("Claude is not signed in.");
  const variant = (b: Node) => (propsOf(b) as unknown as Record<string, string>)["data-variant"];
  // The sign-in window has a "Try again" of its own: the one beside the reason is the last on the page.
  const retry = () => all("BUTTON").filter((b) => b.textContent === "Try again").at(-1)!;
  const labels = all("BUTTON").map((b) => b.textContent);
  expect(labels.indexOf("Sign in")).toBeLessThan(labels.lastIndexOf("Try again"));
  expect(variant(button("Sign in")!)).toBe("default");
  expect(variant(retry())).toBe("outline");
  propsOf(retry()).onClick!();
  await settle();
  to("/read")[2]!.answer({ error: "boom" }, 502);
  await settle();
  to("/check")[1]!.answer({ checks: [{ need: "claude", ok: true }] });
  await settle();
  expect(text()).toContain("Claude could not read this sentence.");
  expect(variant(retry())).toBe("default");
  expect(textarea().value).toBe("news every morning");
  expect(button("Set the details")).toBeDefined();
  warn.mockRestore();
});

test("8: Set the details opens the form with the sentence, and the link back keeps it", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  await draw();
  await type("news every morning");
  await enter();
  to("/read")[0]!.drop();
  await settle();
  await click("Set the details");
  expect(all("FORM")).toHaveLength(1);
  expect(all("TEXTAREA")[0] && textarea().value).toBe("news every morning");
  await click("Write one sentence instead");
  expect(all("FORM")).toHaveLength(0);
  expect(textarea().value).toBe("news every morning");
  warn.mockRestore();
});

test("9: a chip change asks /check only, updates the checks, and a failed check keeps the old ones", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  await draw();
  await readCard("news every morning");
  await click("in this app");
  expect(to("/check")[0]!.body).toEqual({ deliver: "app", needs: [], project: "" });
  to("/check")[0]!.answer({ checks: [{ need: "claude", ok: false }] });
  await settle();
  expect(text()).toContain("Claude is not signed in");
  await click("to your Telegram");
  to("/check")[1]!.answer({ error: "boom" }, 500);
  await settle();
  expect(text()).toContain("Claude is not signed in");
  expect(to("/read")).toHaveLength(1);
  warn.mockRestore();
});

test("10: with something missing, focus asks /check once; with nothing missing, no request", async () => {
  await draw();
  await readCard("news every morning");
  for (const fn of [...focus]) fn();
  await settle();
  expect(to("/check")).toHaveLength(0);
  await type("news every morning please");
  await enter();
  to("/read")[1]!.answer(answerOf("News digest", UNLINKED));
  await settle();
  expect(text()).toContain("Telegram is not linked yet");
  for (const fn of [...focus]) fn();
  await settle();
  expect(to("/check")).toHaveLength(1);
  to("/check")[0]!.answer({ checks: READY });
  await settle();
  expect(text()).toContain("Telegram linked");
});

test("11 and 12: two presses save once; a failure keeps the card; saved clears the kept sentence", async () => {
  await draw();
  await readCard("news every morning");
  press(box, "Save");
  press(box, "Save");
  await settle();
  expect(to("")).toHaveLength(1);
  expect(to("")[0]!.body).toMatchObject({ type: "ask", brief: "news every morning", title: "News digest" });
  to("")[0]!.answer({ error: "disk full" }, 500);
  await settle();
  expect(text()).toContain("Couldn't save this.");
  expect(saveDisabled()).toBe(false);
  await click("Save");
  to("")[1]!.answer({ job: { id: "j1", type: "ask", title: "News digest", brief: "news every morning", nextDueAt: new Date(Date.now() + 86_400_000).toISOString() } });
  await settle();
  expect(done).toHaveLength(1);
  expect(done[0]!.said).toStartWith("Saved. Runs ");
  expect(done[0]!.name).toBe("News digest");
  expect(kept.has("cm.jobs.ask")).toBe(false);
});

test("12: the toast line says when it runs, or what a draft waits for", () => {
  const now = new Date("2026-12-27T10:00:00Z");
  const job = (more: Partial<JobView>) => ({ nextDueAt: "2026-12-28T07:00:00Z", ...more }) as JobView;
  setCurrentLang("id");
  expect(savedText(job({}), now)).toMatch(/^Tersimpan\. Berjalan (besok|hari ini) \d\d\.00\.$/);
  expect(savedText(job({ draft: { missing: ["telegram"], saved: true } }), now)).toBe("Tersimpan sebagai draf. Menyala sendiri begitu Telegram terhubung.");
});

test("13: closing asks nothing, and the sentence is there when it opens again", async () => {
  await draw();
  await type("half a thought");
  await click("Close");
  expect(closed).toBe(1);
  expect(text()).not.toContain("Discard");
  await open(undefined, undefined, false);
  await open();
  expect(textarea().value).toBe("half a thought");
});

const SAVED = {
  id: "j1", type: "ask", agent: "", project: "/work/shop", brief: "news every morning", title: "News digest",
  schedule: { at: "07:00", tz: "UTC" }, deliver: "telegram", needs: ["project"], expiresAt: "2027-01-01T00:00:00Z",
} as unknown as JobView;
const change = async () => {
  await draw(undefined, SAVED);
  to("/check")[0]!.answer({ checks: READY });
  await settle();
};
const patches = () => calls.filter((c) => c.method === "PATCH");

test("changing a saved job: the filled card at once, no reading, no try", async () => {
  kept.set("cm.jobs.ask", "a new job half typed");
  await change();
  expect(textarea().value).toBe("news every morning");
  expect(text()).toContain("News digest");
  expect(text()).toContain("Every day at 07:00");
  expect(text()).toContain("shop");
  expect(to("/read")).toEqual([]);
  expect(button("Save changes")).toBeDefined();
  expect(button("Try it now")).toBeUndefined();
  expect(button("Set the details")).toBeUndefined();
  expect(kept.get("cm.jobs.ask")).toBe("a new job half typed");
});

test("changing only the time sends one PATCH with the schedule, also when pressed twice", async () => {
  await change();
  await click("Working days");
  press(box, "Save changes");
  press(box, "Save changes");
  await settle();
  expect(patches()).toHaveLength(1);
  expect(patches()[0]!.path).toBe("/api/jobs/j1");
  expect(patches()[0]!.body).toEqual({ schedule: { at: "07:00", tz: "UTC", days: [1, 2, 3, 4, 5] } });
  patches()[0]!.answer({ job: { ...SAVED, nextDueAt: new Date(Date.now() + 86_400_000).toISOString() } });
  await settle();
  expect(done).toHaveLength(1);
  expect(done[0]!.how).toBe("edited");
  expect(done[0]!.said).toStartWith("Saved. Runs ");
});

test("saving with nothing changed sends nothing and closes", async () => {
  await change();
  await click("Save changes");
  expect(patches()).toEqual([]);
  expect(to("")).toEqual([]);
  expect(closed).toBe(1);
  expect(done).toEqual([]);
});

test("a changed sentence is read again first, and then goes along as the brief", async () => {
  await change();
  await type("news every evening");
  expect(!!propsOf(button("Save changes")!).disabled).toBe(true);
  await enter();
  to("/read")[0]!.answer(answerOf("News digest"));
  await settle();
  await click("Save changes");
  expect(patches()[0]!.body).toMatchObject({ brief: "news every evening" });
});

test("a job deleted meanwhile says why and keeps his text", async () => {
  await change();
  await click("Working days");
  await click("Save changes");
  patches()[0]!.answer({ error: "no such job: j1" }, 404);
  await settle();
  expect(text()).toContain("No such job: j1");
  expect(textarea().value).toBe("news every morning");
  expect(done).toEqual([]);
});

test("a habit opens a filled card: its day, time and project, this app, nothing read", async () => {
  await draw(undefined, undefined, { habit: { id: "s:x", kind: "schedule", title: "Weekly summary", rhythm: "weekly", weekday: 1, at: "08:00", project: "/work/shop", brief: "Summarise the week" } });
  expect(to("/check")[0]!.body).toEqual({ deliver: "app", needs: ["project"], project: "/work/shop" });
  to("/check")[0]!.answer({ checks: [{ need: "claude", ok: true }, { need: "project", ok: false, name: "shop" }] });
  await settle();
  expect(textarea().value).toBe("Summarise the week");
  expect(text()).toContain("Every Mon at 08:00");
  expect(text()).toContain("in this app");
  expect(text()).toContain("Project shop was not found");
  expect(button("Choose a project")).toBeDefined();
  expect(to("/read")).toEqual([]);
});

test("a habit from a chat with Central opens with no project once the projects say which folder is Central's", async () => {
  projects = [{ cwd: "/data/central", path_display: "/data/central", name: "central", manager: true, root: "/data/central", central: true }];
  await draw(undefined, undefined, { habit: { id: "s:x", kind: "schedule", title: "Weekly summary", rhythm: "weekly", weekday: 1, at: "08:00", project: "/data/central", brief: "Summarise the week" } });
  await settle();
  expect(to("/check").at(-1)!.body).toEqual({ deliver: "app", needs: [], project: "" });
  expect(text()).toContain("No project");
});

test("a sentence handed over is read once as the sheet opens", async () => {
  await draw(undefined, undefined, { read: "news every morning" });
  expect(textarea().value).toBe("news every morning");
  expect(to("/read").map((c) => c.body)).toEqual([{ text: "news every morning" }]);
});

test("the empty page is the box: Enter or an example hands the sentence over", async () => {
  const asked: string[] = [];
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root.render(<JobsEmpty canWrite onRead={(s) => asked.push(s)} />));
  await settle();
  const read = all("BUTTON").find((b) => b.textContent === "")!; // an arrow, named by aria-label
  expect(!!propsOf(read).disabled).toBe(true);
  await enter();
  expect(asked).toEqual([]);
  await type("news every morning");
  await enter();
  expect(asked).toEqual(["news every morning"]);
  await type("");
  const examples = all("BUTTON").filter((b) => b.textContent !== "");
  expect(examples).toHaveLength(3);
  propsOf(examples[0]!).onClick!();
  await settle();
  expect(asked).toHaveLength(2);
  expect(asked[1]).toBe(examples[0]!.textContent);
});

// Not every row of the tiny page carries React's props, so this asks without them too.
const roleOf = (n: Node) => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { role?: string } | undefined)?.role;
const listbox = () => all("UL").filter((u) => roleOf(u) === "listbox");
const searchBox = () => all("INPUT").find((i) => roleOf(i) === "combobox")!;
const option = (name: string) => all("DIV").find((d) => roleOf(d) === "option" && d.textContent.includes(name))!;

test("the place chip opens the project list at once: one press picks, Escape closes only the list", async () => {
  await draw();
  await readCard("news every morning");
  expect(listbox()).toHaveLength(0);
  const chip = () => all("BUTTON").find((b) => (propsOf(b) as unknown as Record<string, unknown>)["aria-haspopup"] === "listbox")!;
  expect(chip().textContent).toBe("No project");
  propsOf(chip()).onClick!();
  await settle();
  expect(listbox()).toHaveLength(1);
  expect(searchBox()).toBeDefined();
  let stopped = false;
  propsOf(searchBox()).onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation: () => void (stopped = true) });
  await settle();
  expect(stopped).toBe(true); // the sheet must not close
  expect(listbox()).toHaveLength(0);
  expect(closed).toBe(0);
  propsOf(chip()).onClick!();
  await settle();
  propsOf(option("shop")).onClick!();
  await settle();
  expect(listbox()).toHaveLength(0);
  expect(chip().textContent).toBe("shop");
});

test("Pick beside a project that was not found opens the same list directly", async () => {
  await draw(undefined, undefined, { habit: { id: "s:x", kind: "schedule", title: "Weekly summary", rhythm: "weekly", weekday: 1, at: "08:00", project: "/work/shop", brief: "Summarise the week" } });
  to("/check")[0]!.answer({ checks: [{ need: "project", ok: false, name: "shop" }] });
  await settle();
  await click("Choose a project");
  expect(listbox()).toHaveLength(1);
  expect(searchBox()).toBeDefined();
});

test("the panel under a narrow chip is at least 18rem and stays inside a 390 px window", () => {
  expect(spanPanel({ left: 40, width: 90 }, 1280, 288)).toEqual({ left: 40, width: 288 });
  expect(spanPanel({ left: 260, width: 90 }, 390, 288)).toEqual({ left: 94, width: 288 });
  expect(spanPanel({ left: 20, width: 600 }, 390, 288)).toEqual({ left: 8, width: 374 });
});

test("the form keeps the draft note whole, on its own line above the buttons", async () => {
  setCurrentLang("id");
  await draw({ type: "telegram", brief: "halo" });
  await type("halo semua"); // a changed form
  const note = all("P").find((p) => (propsOf(p) as unknown as { id?: string }).id === "job-blocked")!;
  expect(note.textContent).toBe("Draf disimpan untuk tab ini.");
  expect((propsOf(note) as unknown as { className: string }).className).not.toContain("truncate");
  expect((note as unknown as { parentNode: Node }).parentNode.nodeName).toBe("FOOTER");
});

test("a read-only dashboard with no jobs shows one line and no box", async () => {
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root.render(<JobsEmpty canWrite={false} onRead={() => {}} />));
  await settle();
  expect(text()).toBe("Nothing scheduled yet");
  expect(all("TEXTAREA")).toEqual([]);
});

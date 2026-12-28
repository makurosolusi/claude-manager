// What sits around a schedule made from one sentence: Save on the page, a draft's icon, the floating panel's toast, and how a time reads.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { JobsFloat } from "../src/web/components/jobs.float.tsx";
import { JobList } from "../src/web/components/project.detail.sections.tsx";
import { ComingPanel } from "../src/web/components/workspace.dock.coming.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { fmtRun, scheduleSummary } from "../src/web/lib/job.schedule.ts";
import { kindLabel, type JobView } from "../src/web/lib/jobs.client.ts";
import { JobDetailPage } from "../src/web/pages/job-detail.page.tsx";
import { JobsPage } from "../src/web/pages/jobs.page.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, markupOf, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const job = (over: Partial<JobView> = {}): JobView => ({
  id: "j12", type: "ask", agent: "", project: "", brief: "setiap pagi cari berita", title: "News digest", deliver: "app", needs: [],
  schedule: { at: "07:00", tz: "UTC" }, caps: { maxRuns: 50, maxRuntimeMin: 10, usdPerDay: 1, failPause: 3 }, expiresAt: "2030-01-09T10:00:00.000Z",
  status: "active", runs: 0, failStreak: 0, nextDueAt: "2030-01-03T07:00:00.000Z", createdBy: "owner",
  createdAt: "2030-01-01T10:00:00.000Z", updatedAt: "2030-01-01T10:00:00.000Z", spentToday: 0, waitingForOk: false, ...over,
});
const tried = job({ status: "paused", pauseReason: "draft", nextDueAt: undefined, draft: { saved: false, missing: [] } });

interface Call { path: string; answer: (data: unknown, status?: number) => void }
let posts: Call[] = [];
let listed: JobView[] = [];
let reads = 0;
let restore = () => {};
let unstub = () => {};
let root: Root | undefined;
let box: HTMLElement;
let region: HTMLElement;
const realFetch = globalThis.fetch;
/** What the page and the floating panel ask of a browser beyond the tiny page. */
const BROWSER = { history: { state: null, pushState() {}, replaceState() {}, back() {} }, innerWidth: 1200, innerHeight: 800 };
const had = Object.keys(BROWSER).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);

beforeAll(() => {
  restore = installTinyDom();
  for (const [k, value] of Object.entries(BROWSER)) {
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
    Object.defineProperty(window, k, { configurable: true, writable: true, value });
  }
  unstub = stubDialog();
  (document.documentElement.style as unknown as { removeProperty: () => void }).removeProperty = () => {};
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/session") return Promise.resolve(Response.json({ token: "test-only", write: true }));
    if (path === "/api/jobs" && (!init?.method || init.method === "GET")) { reads++; return Promise.resolve(Response.json({ items: listed })); }
    if (path === "/api/jobs/j12" && (!init?.method || init.method === "GET")) return Promise.resolve(Response.json({ job: listed[0] }));
    if (!init?.method || init.method === "GET") return Promise.resolve(Response.json(path === "/api/claude/projects" ? [] : { items: [], tiers: {} }));
    return new Promise<Response>((resolve) => posts.push({ path, answer: (data, status = 200) => resolve(Response.json(data, { status })) }));
  }) as typeof fetch;
});
beforeEach(() => {
  posts = [];
  reads = 0;
  listed = [];
  box = tinyBox();
  // Toasts land in the one shared region; here it is a box the test can read.
  region = tinyBox();
  (document as unknown as { getElementById: (id: string) => HTMLElement | null }).getElementById = (id) => (id === "cm-toaster" ? region : null);
  resetSession();
});
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = undefined;
  await Bun.sleep(5);
  resetStore();
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20);
  (document as unknown as { getElementById: () => null }).getElementById = () => null;
  globalThis.fetch = realFetch;
  unstub();
  restore();
  for (const [k, d] of had) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete (globalThis as unknown as Record<string, unknown>)[k];
  }
});

const settle = async () => { await Bun.sleep(20); flushSync(() => {}); };
/** Waits for a chain of answers and reads: a fixed pause is too short on a loaded machine. */
const until = async (met: () => boolean) => {
  const end = Date.now() + 3000;
  while (!met() && Date.now() < end) {
    await Bun.sleep(1);
    flushSync(() => {});
  }
};
const draw = async (node: React.ReactNode) => {
  root = createRoot(box);
  flushSync(() => root!.render(node));
  await settle();
};

test("Save on the Schedule page asks once, changes nothing before the answer, then reads again and says when it runs", async () => {
  listed = [tried];
  await draw(<JobsPage dataVersion={0} />);
  press(box, "Save: News digest");
  press(box, "Save: News digest");
  await settle();
  expect(posts.map((p) => p.path)).toEqual(["/api/jobs/j12/save"]);
  expect(box.textContent).toContain("Not saved yet");
  expect(region.textContent).toBe("");
  const before = reads;
  listed = [job()];
  posts[0]!.answer({ job: job() });
  await until(() => reads > before && !box.textContent!.includes("Not saved yet") && region.textContent!.includes("Saved. Runs "));
  expect(reads).toBeGreaterThan(before);
  expect(box.textContent).not.toContain("Not saved yet");
  expect(region.textContent).toContain("Saved. Runs ");
  expect(region.textContent).toContain("News digest");
});

test("Save that leaves a draft says what it waits for; a failed Save is said on the page and the row stays", async () => {
  listed = [tried];
  await draw(<JobsPage dataVersion={0} />);
  press(box, "Save: News digest");
  await settle();
  posts[0]!.answer({ error: "disk full" }, 500);
  await settle();
  expect(box.textContent).toContain("Couldn't save News digest.");
  expect(box.textContent).toContain("Not saved yet");
  press(box, "Save: News digest");
  await settle();
  posts[1]!.answer({ job: { ...tried, draft: { saved: true, missing: ["telegram"] } } });
  await settle();
  expect(region.textContent).toContain("It turns on by itself once Telegram is linked.");
});

const failed = job({ lastRun: { id: "r1", jobId: "j12", n: 1, managerId: "", startedAt: "2030-01-01T07:00:00.000Z", status: "failed", summary: "no news" } });

test("Try again on a failed row runs the job once, also on a double tap", async () => {
  listed = [failed];
  await draw(<JobsPage dataVersion={0} />);
  press(box, "Try again: News digest");
  press(box, "Try again: News digest");
  await settle();
  expect(posts.map((p) => p.path)).toEqual(["/api/jobs/j12/run"]);
});

test("a row saved on the page is marked New all over", async () => {
  listed = [tried];
  await draw(<JobsPage dataVersion={0} />);
  press(box, "Save: News digest");
  await settle();
  listed = [job()];
  posts[0]!.answer({ job: job() });
  await until(() => markupOf(box).includes("data-mark"));
  expect(markupOf(box)).toMatch(/<TR[^>]*bg-tone-success-bg/);
});

test("a job's page on a phone has one main button and a menu with every other action; a wide page keeps its buttons", async () => {
  const phone = async (j: JobView) => {
    listed = [j];
    await draw(<JobDetailPage id="j12" dataVersion={0} />);
    const html = markupOf(box);
    expect(html).toContain("flex flex-wrap gap-2 max-sm:hidden");
    const part = html.slice(html.indexOf("data-phone-actions"));
    flushSync(() => root!.unmount());
    root = undefined;
    resetStore();
    box = tinyBox();
    return part;
  };
  expect(await phone(tried)).toContain("Save: News digest");
  const main = await phone(failed);
  expect(main).toContain("Try again: News digest");
  expect(main).toContain("More actions for News digest");
  expect(main).toContain("sm:hidden");
});

test("the phone menu of a job's page reaches edit, run, pause and delete, and leaves out the link to itself", async () => {
  listed = [failed];
  await draw(<JobDetailPage id="j12" dataVersion={0} />);
  const items = [...markupOf(box).matchAll(/role="menuitem"[^>]*>([^<]*)</g)].map((m) => m[1]);
  expect(items).toEqual(["Edit", "Run now", "Pause", "Delete"]);
});

test("a draft shows its own icon in the project list, not the pause icon; a paused job keeps it", () => {
  const list = (j: JobView) => renderToStaticMarkup(<JobList jobs={[j]} />);
  expect(list(tried)).toContain("lucide-circle-dashed");
  expect(list(tried)).not.toContain("lucide-circle-pause");
  expect(list({ ...tried, draft: { saved: true, missing: ["telegram"] } })).toContain("lucide-hourglass");
  expect(list(job({ status: "paused", pauseReason: "owner" }))).toContain("lucide-circle-pause");
});

test("a draft shows its own icon in the dock's jobs; a paused job the pause icon", async () => {
  listed = [tried, job({ id: "j2", status: "paused", pauseReason: "owner" })];
  await draw(<ComingPanel />);
  const rows = markupOf(box).split("<LI").filter((r) => r.includes("#/jobs/j"));
  expect(rows.find((r) => r.includes("#/jobs/j12"))).toContain("lucide-circle-dashed");
  expect(rows.find((r) => r.includes("#/jobs/j12"))).not.toContain("lucide-circle-pause");
  expect(rows.find((r) => r.includes("#/jobs/j2\""))).toContain("lucide-circle-pause");
});

test("a job made from the floating panel is told by the same toast as on the page", async () => {
  await draw(<JobsFloat badge={{ running: 0, failed: false }} data={{ jobs: [], lastRun: () => undefined, loading: false, error: undefined, okAt: 1, staleAt: undefined }} refresh={() => {}} />);
  const body = document.body as unknown as HTMLElement;
  type Node = { nodeName: string; textContent: string; childNodes: Node[] };
  const find = (n: Node, is: (n: Node) => boolean): Node | undefined => (is(n) ? n : n.childNodes.map((c) => find(c, is)).find(Boolean));
  // The panel's list, the sheet and the toast are each downloaded when first needed.
  const pressOnceThere = async (at: HTMLElement, text: string) => {
    await until(() => !!find(at as unknown as Node, (n) => n.nodeName === "BUTTON" && n.textContent === text));
    press(at, text);
  };
  const field = () => find(box as unknown as Node, (n) => n.nodeName === "TEXTAREA");
  const textarea = () => Object.entries(field()!).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { value: string; onChange: (e: object) => void; onKeyDown: (e: object) => void };
  press(box, "Schedule: none running");
  await pressOnceThere(body, "New job");
  await until(() => !!field());
  textarea().onChange({ target: { value: "setiap pagi cari berita" } });
  await until(() => textarea().value === "setiap pagi cari berita");
  textarea().onKeyDown({ key: "Enter", shiftKey: false, nativeEvent: {}, preventDefault() {} });
  await until(() => posts.length > 0);
  const asked = posts.length;
  posts[0]!.answer({ reading: { title: "News digest", schedule: { at: "07:00", tz: "UTC" }, deliver: "app", needs: [], project: "" }, checks: [] });
  await pressOnceThere(box, "Save");
  await until(() => posts.length > asked);
  posts.at(-1)!.answer({ job: job() });
  await until(() => region.textContent!.includes("Open job"));
  expect(region.textContent).toContain("Saved. Runs ");
  expect(region.textContent).toContain("News digest");
  expect(region.textContent).toContain("Open job");
});

test("a schedule reads the same everywhere: Setiap and a dot in Indonesian, a colon in English", () => {
  const at = { at: "07:00", tz: "UTC" };
  const run = new Date("2026-12-07T09:00:00Z");
  expect(kindLabel(job())).toBe("Every day at 07:00");
  expect(kindLabel(job({ type: "schedule", schedule: at }))).toBe("Schedule: Every day at 07:00");
  expect(fmtRun(run, "UTC")).toBe("Mon 7 Dec, 09:00");
  setCurrentLang("id");
  expect(kindLabel(job())).toBe("Setiap hari 07.00");
  expect(kindLabel(job({ type: "schedule", schedule: at }))).toBe("Jadwal: Setiap hari 07.00");
  expect(scheduleSummary(at, "UTC")).toBe("Berjalan setiap hari pukul 07.00, waktu Anda (UTC).");
  expect(scheduleSummary({ every: 120 }, "UTC")).toStartWith("Berjalan setiap 2 jam");
  expect(fmtRun(run, "UTC")).toEndWith("09.00");
});

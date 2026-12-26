// Pages that were filled once are filled at once when he comes back (T-1774): the last content on the first draw, what changes
// something waits for this visit's read, and a failed read keeps the content.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { smartDefaults } from "../src/config/config.smart.ts";
import type { CentralOverview } from "../src/host/host.types.ts";
import { GlobalNotes } from "../src/web/components/brain.global.tsx";
import { CentralSide } from "../src/web/components/central.side.tsx";
import { ManagerPeek } from "../src/web/components/managers.peek.tsx";
import { SummaryStrip } from "../src/web/components/managers.summary.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { HomeSeen } from "../src/web/lib/home.workers.ts";
import { seedManagers } from "../src/web/lib/managers.list.shared.ts";
import { useManagerRows } from "../src/web/lib/managers.list.store.ts";
import { unifiedRows } from "../src/web/lib/managers.unified.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { BudgetPage } from "../src/web/pages/budget.page.tsx";
import { ManagersPage } from "../src/web/pages/managers.page.tsx";
import { RemotesPage } from "../src/web/pages/remotes.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import { OutsideSessionView } from "../src/web/components/manager.session.outside.tsx";
import { continueOf } from "../src/web/lib/managers.list.ts";
import { ruleOf } from "../src/web/lib/view.tab.allow.ts";
import { useShells } from "../src/web/lib/shells.client.ts";
import { useApps } from "../src/web/lib/machine.apps.ts";
import { heldName } from "../src/web/lib/workspace.dock.read.ts";

const LONG = `${"a-very-long-project-name-".repeat(6)}end`;
const ISO = "2026-12-24T12:00:00.000Z";

const overview: CentralOverview = {
  projects: [{ project: LONG, projectKey: "shop", cwd: "/p/shop", openTasks: 2, topTasks: [], reports: [], notes: [], manager: { id: "m-shop", label: "shop", status: "working", lastActivity: ISO } }],
  more: 0, handoffs: [],
};
const budget = {
  state: { level: "ok", spentTodayUsd: 4.2, limitTodayUsd: 20, perManager: {} },
  settings: { ...smartDefaults().budget, enabled: true, dailyUsd: 20 }, override: { date: null, extraUsd: 0 },
  smart: { ...smartDefaults(), budget: { ...smartDefaults().budget, enabled: true, dailyUsd: 20 } }, etag: "e1", warnings: [],
};

const note = (id: string, text: string) => ({ id, text, scope: "global", source: { by: "owner" }, pinned: false, createdAt: ISO });

const remote = {
  name: "build-box", alias: LONG, state: "ok", online: true, version: "1.4.0", protocol: 1, mismatch: false, lastSeenAt: Date.now() - 120_000, lastError: null,
  unacked: 1, blockers: 0, asks: 0, remote: { tunnelOn: true, localPort: 5859, label: null, localhostNames: false },
};

/** What each remote's card asks for itself, folded or not. These never fail: a refusal raises a toast, which this tiny page cannot draw. */
const CARD_ANSWERS: Record<string, unknown> = {
  "/api/nodes/build-box/status": { online: true, version: "1.4.0", protocol: 1, mismatch: false, signedIn: true, unattended: false, freeDiskBytes: 1e9, error: null },
  "/api/remotes/build-box/forwards": { forwards: [] },
};
const ANSWERS: Record<string, unknown> = {
  "/api/nodes": { nodes: [remote] },
  "/api/central": overview,
  "/api/budget": budget,
  "/api/managers": { managers: [], others: [] },
  "/api/brain/_global": { items: [note("g1", "Deploys go out on Fridays")], candidates: [note("c1", LONG)], etag: "g" },
};

let mode: "answers" | "holds" | "fails" = "answers";
let waiting: (() => void)[] = [];
let asked: string[] = [];
const answer = (path: string) => (path in ANSWERS ? Response.json(ANSWERS[path]) : Response.json({ error: "not in this test" }, { status: 404 }));
const fakeFetch = (async (input: string | URL | Request) => {
  const { pathname } = new URL(String(input), "http://localhost");
  if (pathname === "/api/session") return Response.json({ token: "test-only", write: true });
  asked.push(pathname);
  if (pathname in CARD_ANSWERS) return Response.json(CARD_ANSWERS[pathname]);
  if (mode === "holds") await new Promise<void>((done) => waiting.push(done));
  if (mode === "fails") return Response.json({ error: "broken" }, { status: 500 });
  return answer(pathname);
}) as unknown as typeof fetch;

const tick = () => Bun.sleep(25);
/** Every read left open answers now. */
const land = async () => {
  mode = "answers";
  for (const done of waiting.splice(0)) done();
  await tick();
};

const names = ["fetch", "WebSocket"] as const;
const real = names.map((n) => [n, globalThis[n]] as const);
let restore = () => {};
let quiet: { mockRestore(): void };
let root: Root | null = null;
let box = tinyBox();
beforeAll(async () => {
  restore = installTinyDom();
  Object.assign(globalThis, { fetch: fakeFetch, WebSocket: class { readyState = 0; send() {} close() {} } });
  quiet = spyOn(console, "warn").mockImplementation(() => {}); // the failing server is meant
  await loadSession();
});
const open = (page: ReactNode) => {
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(page));
};
const leave = async () => { flushSync(() => root?.unmount()); root = null; await tick(); };
afterEach(async () => {
  await land();
  await leave();
  resetStore();
  asked = [];
});
afterAll(async () => {
  closeManagersSocket();
  resetSession();
  await Bun.sleep(30); // React's scheduler looks at `window` once after the last unmount
  quiet.mockRestore();
  Object.assign(globalThis, Object.fromEntries(real));
  restore();
});

interface Node { nodeName: string; childNodes: Node[]; parentNode: Node | null; textContent: string; getAttribute?(k: string): string | null }
const all = (n: Node = box as unknown as Node): Node[] => [n, ...n.childNodes.flatMap((c) => all(c))];
const off = (n: Node | null): boolean => !!n && ((n.getAttribute?.("disabled") ?? null) !== null || off(n.parentNode));
const named = (label: string) => {
  const found = all().filter((n) => ["BUTTON", "INPUT", "SELECT"].includes(n.nodeName) && (n.getAttribute?.("aria-label") ?? n.textContent).trim().startsWith(label));
  expect([label, found.length > 0]).toEqual([label, true]);
  return found;
};
const text = () => box.textContent;
/** Runs the click handler React keeps on the element: the tiny page has no events. */
const press = (label: string) => {
  const el = named(label)[0] as unknown as Record<string, { onClick(): void }>;
  el[Object.keys(el).find((k) => k.startsWith("__reactProps$"))!]!.onClick();
};

/** First visit loads, he leaves, and comes back while the server does what `next` says. */
const visitAgain = async (page: ReactNode, next: "holds" | "fails") => {
  open(page);
  await tick();
  await leave();
  mode = next;
  asked = [];
  open(page);
};

const central = <CentralSide readOnly={false} onNavigate={() => {}} />;

test("Central: the projects are there at once, and what they do is not said until it is read", async () => {
  await visitAgain(central, "holds");
  expect(text()).toContain(LONG);
  expect(text()).toContain("Not checked yet");
  expect(text()).not.toMatch(/Working|Loading your projects|Nothing needs you/);
  await tick();
  expect(asked.filter((p) => p === "/api/central")).toHaveLength(1);
  expect(asked.filter((p) => p === "/api/managers")).toHaveLength(1); // the last visit's poll is gone, so this one reads at once
  await land();
  expect(text()).toContain("Working");
  expect(text()).not.toContain("Not checked yet");
});

test("Central: a failed read keeps the projects, says so and offers to try again", async () => {
  await visitAgain(central, "fails");
  await tick();
  expect(text()).toContain(LONG);
  expect(text()).toContain("This may be out of date");
  expect(text()).toContain("Not checked yet");
  expect(off(named("Try again")[0]!)).toBe(false);
});

test("Budget: the settings are there at once, and can be changed after the read", async () => {
  await visitAgain(<BudgetPage />, "holds");
  expect(text()).toContain("$4.20");
  expect(text()).not.toMatch(/Loading|Saving/);
  expect(named("Save").every(off)).toBe(true);
  expect(all().filter((n) => n.getAttribute?.("role") === "switch").every(off)).toBe(true);
  await tick();
  expect(asked.filter((p) => p === "/api/budget")).toHaveLength(1);
  await land();
  expect(named("Save").some(off)).toBe(false);
});

const NOTE_ACTIONS = ["Pin note", "Remove note", "Confirm", "Add note", "Promote", "Dismiss"];
test("Global memory: the notes are there at once, and can be changed after the read", async () => {
  await visitAgain(<GlobalNotes brainKey={null} readOnly={false} />, "holds");
  expect(text()).toContain("Deploys go out on Fridays");
  expect(text()).toContain(LONG);
  for (const label of NOTE_ACTIONS) expect([label, named(label).every(off)]).toEqual([label, true]);
  await tick();
  expect(asked.filter((p) => p === "/api/brain/_global")).toHaveLength(1);
  await land();
  for (const label of NOTE_ACTIONS) expect([label, named(label).some(off)]).toEqual([label, false]);
});

test("Global memory: a failed read keeps the notes, locked; Retry reads again and the error goes", async () => {
  await visitAgain(<GlobalNotes brainKey={null} readOnly={false} />, "fails");
  await tick();
  expect(text()).toContain("Deploys go out on Fridays");
  expect(text()).toContain("Couldn't load global notes");
  expect(named("Remove note").every(off)).toBe(true);
  mode = "answers";
  flushSync(() => press("Retry"));
  await tick();
  expect(text()).not.toContain("Couldn't load global notes");
  expect(named("Remove note").some(off)).toBe(false);
});

test("Global memory: what one project's answer says about its budget is not shown for another", async () => {
  open(<GlobalNotes brainKey="shop" readOnly={false} />);
  await tick();
  await leave();
  mode = "holds";
  open(<GlobalNotes brainKey="blog" readOnly={false} />);
  expect(text()).not.toContain("Deploys go out on Fridays");
});

const remotes = <RemotesPage dataVersion={0} />;
const dot = () => all().filter((n) => n.getAttribute?.("role") === "img").map((n) => n.getAttribute!("aria-label"));
const REMOTE_ACTIONS = ["Tunnel off", "Edit", "Remove"];
test("Remotes: the list is there at once, says nothing is up, and can be changed after the read", async () => {
  await visitAgain(remotes, "holds");
  expect(text()).toContain("build-box");
  expect(text()).toContain("Tunnel: Not checked yet");
  expect(dot()).toContain("Not checked yet");
  expect(text()).not.toMatch(/1 online|Connecting/);
  flushSync(() => press("build-box"));
  // The first of each: the closed "Remove?" question behind the button has a Remove of its own.
  for (const label of REMOTE_ACTIONS) expect([label, off(named(label)[0]!)]).toEqual([label, true]);
  await tick();
  expect(asked.filter((p) => p === "/api/nodes")).toHaveLength(1);
  await land();
  expect(text()).toContain("1 online");
  expect(dot()).toContain("Healthy");
  for (const label of REMOTE_ACTIONS) expect([label, named(label).some(off)]).toEqual([label, false]);});

test("Remotes: a failed read keeps the list, unchecked, and Retry reads again", async () => {
  await visitAgain(remotes, "fails");
  await tick();
  expect(text()).toContain("build-box");
  expect(text()).toContain("Couldn't load remotes");
  expect(dot()).toContain("Not checked yet");
  mode = "answers";
  flushSync(() => press("Retry"));
  await tick();
  expect(text()).not.toContain("Couldn't load remotes");
  expect(dot()).toContain("Healthy");
});

const shop = { id: "m-shop", cwd: `/p/${LONG}`, label: "Shop", callName: "gull", agent: "manager", mode: "chat", status: "working", pid: 1, createdAt: ISO, restarts: [], transcriptPath: null, workers: 1 };
const helper = { taskId: "t1", agentId: "a1", type: "coder", description: "Builds the cart", status: "running", by: null, startedAt: ISO, lastTool: null, unsafe: false, transcriptPath: null };
const home = <ManagersPage since="" range="30d" dataVersion={0} params={new URLSearchParams()} />;
/** Runs `check` while the server knows one working manager with one helper. */
const withManager = async (check: () => Promise<void>) => {
  const none = ANSWERS["/api/managers"];
  Object.assign(ANSWERS, { "/api/managers": { managers: [shop], others: [], max: 5 }, "/api/managers/m-shop/workers": { workers: [helper] } });
  try { await check(); } finally {
    await land();
    await leave();
    ANSWERS["/api/managers"] = none;
    delete ANSWERS["/api/managers/m-shop/workers"];
    seedManagers([]); // forgets the list for the next test
  }
};
const faces = () => all().filter((n) => n.getAttribute?.("data-bot") === "coder" || n.getAttribute?.("aria-label")?.includes("working for")).length;

test("Home: the managers are there at once, nobody is said to work, and rows can be changed after the read", () => withManager(async () => {
  await visitAgain(home, "holds");
  expect(text()).toContain(LONG);
  expect(text()).toContain("Not checked yet");
  expect(text()).not.toMatch(/Loading managers|Working,|1 helper/);
  expect(faces()).toBe(0);
  expect(named("More actions").every(off)).toBe(true);
  expect(off(named("New manager")[0]!)).toBe(false);
  await tick();
  expect(asked.filter((p) => p === "/api/managers/m-shop/workers")).toHaveLength(1);
  await land();
  await tick();
  expect(text()).not.toContain("Not checked yet");
  expect(faces()).toBeGreaterThan(0);
  expect(named("More actions").some(off)).toBe(false);
}));

/** As the app's shell: the list is being read on every page, so a page that opens starts no read of that shared one. */
function Shell() {
  useManagerRows();
  return null;
}

test("Home: a manager the page itself read is there on the return, before the shell's next poll", () => withManager(async () => {
  const some = ANSWERS["/api/managers"];
  ANSWERS["/api/managers"] = { managers: [], others: [] };
  const shell = createRoot(tinyBox());
  try {
    flushSync(() => shell.render(<Shell />));
    await tick();
    ANSWERS["/api/managers"] = some; // started a moment ago
    await visitAgain(home, "holds");
    expect(text()).toContain(LONG);
    expect(text()).not.toContain("No managers yet");
  } finally {
    flushSync(() => shell.unmount());
    await tick();
  }
}));

test("Home: the peek panel does not say who works before the read", () => {
  const [row] = unifiedRows({ managers: [shop as never], others: [], now: Date.parse(ISO), home: null }).running;
  const peek = (stale: boolean) => renderToStaticMarkup(
    <HomeSeen value={{ stale, unread: new Set() }}><ManagerPeek row={row!} teams={[]} onClose={() => {}} /></HomeSeen>);
  expect(peek(true)).toContain("Not checked yet");
  expect(peek(true)).not.toMatch(/>Working<|1 helper/);
  expect(peek(false)).not.toContain("Not checked yet");
});

test("Home: the tiles say nobody works and nothing waits only once that was read", () => withManager(async () => {
  const claims = /No bots working|Nothing needs you/;
  await visitAgain(home, "holds");
  expect(text()).toContain("Working nowNot checked yet");
  expect(text()).not.toMatch(claims);
  await leave();
  await land();

  // The list is read, the helpers are not: a refused read leaves them unknown.
  delete ANSWERS["/api/managers/m-shop/workers"];
  resetStore();
  open(home);
  await tick();
  expect(text()).toContain("Working nowNot checked yet");
  await leave();

  ANSWERS["/api/managers/m-shop/workers"] = { workers: [] };
  open(home);
  await tick();
  expect(text()).toContain("Working nowNo bots working");
}));

test("Home: the summary does not say nothing needs him while the list is from before", () => {
  const strip = (stale: boolean) => renderToStaticMarkup(
    <HomeSeen value={{ stale, unread: new Set() }}><SummaryStrip host="running" attention={[]} canWrite /></HomeSeen>);
  expect(strip(true)).not.toMatch(/No bots working|Nothing needs you/);
  expect(strip(true).match(/Not checked yet/g)).toHaveLength(2);
  expect(strip(false)).toMatch(/No bots working.*Nothing needs you/);
});

test("Home: a failed read keeps the managers, unchecked and locked, and Try again reads again", () => withManager(async () => {
  await visitAgain(home, "fails");
  await tick();
  expect(text()).toContain(LONG);
  expect(text()).toContain("Not checked yet");
  expect(named("More actions").every(off)).toBe(true);
  mode = "answers";
  flushSync(() => press("Try again"));
  await tick();
  expect(named("More actions").some(off)).toBe(false);
}));

test("Budget: a failed read keeps the settings, locked, with Retry", async () => {
  await visitAgain(<BudgetPage />, "fails");
  await tick();
  expect(text()).toContain("$4.20");
  expect(text()).toContain("Couldn't load the budget");
  expect(named("Save").every(off)).toBe(true);
  expect(off(named("Retry")[0]!)).toBe(false);
});

const shell = (taskId: string, endedAt?: number) => ({ taskId, cmd: "bun run dev", cwd: "/p/shop", startedBy: "manager", managerId: "m1", startedAt: 1, state: endedAt ? "completed" : "running", ...(endedAt ? { endedAt } : {}) });

test("Shells: a return draws the ended ones at once and no running one before the read; a reload keeps none", async () => {
  ANSWERS["/api/managers/m1/shells"] = [shell("run"), shell("done", 2)];
  let seen: { taskId: string }[] = [];
  const Chip = ({ id }: { id: string }) => { seen = useShells(id, true); return null; };
  const ids = () => seen.map((s) => s.taskId);
  open(<Chip id="m1" />);
  await tick();
  expect(ids()).toEqual(["run", "done"]);
  await leave();
  mode = "holds";
  open(<Chip id="m1" />);
  expect(ids()).toEqual(["done"]);
  await tick();
  await land();
  expect(ids()).toEqual(["run", "done"]);
  mode = "holds";
  flushSync(() => root!.render(<Chip id="m2" />));
  expect(ids()).toEqual([]);
  expect(ruleOf(heldName("card:shells", "m1")) ?? "never").toBe("never");
});

test("Machine apps: a return draws the list at once with the time it was read; a reload keeps none", async () => {
  ANSWERS["/api/machine/apps"] = { supported: true, apps: [{ name: "Editor" }], availableBytes: 1, cap: 4, ratio: 1 };
  let seen!: ReturnType<typeof useApps>;
  const Card = () => { seen = useApps(0); return null; };
  open(<Card />);
  await tick();
  const okAt = seen.okAt;
  expect(okAt).toBeGreaterThan(0);
  await leave();
  mode = "holds";
  open(<Card />);
  expect([seen.data?.apps[0]?.name, seen.okAt, seen.loading]).toEqual(["Editor", okAt, false]);
  expect(ruleOf("card:machine.apps") ?? "never").toBe("never");
});

const said = (id: string, words: string) => ({ id, role: "user", ts: ISO, text: words, tools: [] });
const outsideRow = { sessionId: "s-out", title: "Shop work", cwd: "/p/shop", source: "live", alive: false, status: "idle", agentId: null, lastTs: ISO, continueOptions: ["resume"], agent: null };
const PAGE = "/api/managers/s-out/transcript";

test("Outside session: held with its earlier pages; Continue waits for this visit's read; a reload keeps none", async () => {
  ANSWERS[PAGE] = { items: [said("u2", "ship the shop")], before: 100, skipped: 0 };
  ANSWERS["/api/managers/outside"] = { items: [outsideRow] };
  const page = <OutsideSessionView id="s-out" readOnly={false} />;
  const go = continueOf({ continueOptions: ["resume"] }).label;
  open(page);
  await tick();
  ANSWERS[PAGE] = { items: [said("u1", "open the shop")], before: null, skipped: 0 };
  press("Load earlier");
  await tick();
  await leave();
  ANSWERS[PAGE] = { items: [said("u2", "ship the shop")], before: 100, skipped: 0 };
  mode = "holds";
  open(page);
  expect(text()).toContain("open the shop");
  expect(text()).toContain("ship the shop");
  expect(text()).toContain("Shop work");
  expect(text()).not.toContain("Load earlier");
  expect(off(named(go)[0]!)).toBe(true);
  await tick();
  await land();
  expect(off(named(go)[0]!)).toBe(false);
  expect(ruleOf(heldName("card:outside.session", "s-out")) ?? "never").toBe("never");

  // More was said while away than one page holds: no silent gap, the list starts over with its "Load earlier".
  await leave();
  ANSWERS[PAGE] = { items: [said("u9", "much later")], before: 900, skipped: 0 };
  open(page);
  await tick();
  expect(text()).toContain("much later");
  expect(text()).not.toContain("open the shop");
  expect(text()).toContain("Load earlier");
});

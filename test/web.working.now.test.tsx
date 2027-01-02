// T-1774: who works in a chat, and who is free, is never said before it was read: kept over a page change, unknown after a reload.
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { useActiveData, type ActiveData } from "../src/web/components/workspace.active.data.tsx";
import { NowBody, nowCard, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import { peopleMeta } from "../src/web/components/workspace.dock.people.tsx";
import { TeamFaces } from "../src/web/components/workspace.dock.team.tsx";
import { TeamHero } from "../src/web/components/workspace.hero.tsx";
import { TeamView, type TeamProps } from "../src/web/components/workspace.team.tsx";
import { PLAIN, type Hero } from "../src/web/lib/workspace.hero.ts";
import { botsOf } from "../src/web/lib/workspace.team.ts";
import { heldEntries, resetStore } from "../src/web/lib/api.store.ts";
import { fill } from "../src/web/lib/first.draw.ts";
import { useHeroData, type HeroData } from "../src/web/lib/workspace.hero.use.ts";
import { tabData } from "../src/web/lib/view.tab.allow.ts";
import { ID, frame, installCatchUp, root, settle, snapshot } from "./web.chat.catchup.helpers.tsx";

installCatchUp();

const helper = (over: Partial<WorkerView> = {}): WorkerView =>
  ({ taskId: "t1", agentId: "ab1", toolUseId: "tu1", type: "coder", status: "running", description: "Fix the cart", startedAt: "2026-12-26T10:00:00.000Z", ...over }) as WorkerView;
const record = (pid: number | null) => ({ id: ID, pid, status: pid ? "working" : "waiting", agent: "claude", cwd: "/work", restarts: [], transcriptPath: "/t", createdAt: "2026-12-01T00:00:00.000Z", mode: "chat", name: "Shop" });

/** What the host and the session's own files say; a `gate` holds that answer back. */
let host: { pid: number | null; workers: WorkerView[]; gate?: Promise<void>; down?: boolean };
let files: { workers: WorkerView[]; gate?: Promise<void>; down?: boolean; asked: number };
beforeAll(() => {
  const rest = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    const answer = async (from: { gate?: Promise<void>; down?: boolean }, body: () => object) => {
      await from.gate;
      return from.down ? Response.json({ error: "no answer" }, { status: 500 }) : Response.json(body());
    };
    if (pathname === `/api/managers/${ID}`) return answer(host, () => ({ manager: record(host.pid), health: [], approvals: [], events: [{ type: "user", uuid: "u1", text: "turn 1" }], workers: host.workers }));
    if (pathname === `/api/managers/${ID}/terminal/workers`) { files.asked++; return answer(files, () => ({ workers: files.workers })); }
    if (pathname === `/api/managers/${ID}/workers`) return answer(host, () => ({ workers: host.workers }));
    if (pathname === "/api/managers") return Response.json({ managers: [record(host.pid)], others: [], max: 5 });
    return rest(input, init);
  }) as typeof fetch;
});
beforeEach(() => {
  host = { pid: 7, workers: [helper()] };
  files = { workers: [], asked: 0 };
});
afterEach(() => fill([]));

const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
let data: ActiveData;
/** The helpers at every draw: a wrong word for one draw is seen too. */
let drawn: (string[] | null)[] = [];
function Page() {
  data = useActiveData({ id: ID, root: undefined, changes, onOpenChanges: () => {}, filesRev: "" });
  drawn.push(data.s.view.workerViews?.map((w) => `${w.type} ${w.status}`) ?? null);
  return null;
}
const open = () => { drawn = []; flushSync(() => root.render(<Page />)); };
const leave = () => flushSync(() => root.render(null));
const WORKS = ["coder running"];
const gate = () => Promise.withResolvers<void>();

/** The page as a reload leaves it: only what the tab copy may hold is still there. */
function reload(): void {
  const kept = heldEntries().map(({ entry }) => ({ ...entry, data: tabData(entry.path, entry.data) })).filter((e) => e.data !== undefined);
  resetStore();
  const list = { managers: [{ ...record(7), pid: null, transcriptPath: null, status: "waiting" }], others: [], max: 5 };
  fill([...kept.filter((e) => e.path !== "/api/managers"), { url: "/api/managers", path: "/api/managers", data: list, okAt: Date.now() }]);
}

test("a page change keeps who works until the fresh read is in, then takes what that says", async () => {
  open();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
  leave();
  const read = gate();
  host = { pid: 7, workers: [], gate: read.promise };
  open();
  await settle();
  expect(drawn.filter((d) => d === null || d.length === 0)).toEqual([]);
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual([]);
});

test("a read that failed says nothing about who works, rather than what was so before", async () => {
  open();
  await settle();
  leave();
  host = { ...host, down: true };
  open();
  await settle();
  expect(drawn.at(-1)).toBeNull();
});

test("after a reload nobody is named working or free until the read", async () => {
  open();
  await settle();
  leave();
  reload();
  const read = gate();
  host.gate = read.promise;
  open();
  await settle();
  expect(new Set(drawn)).toEqual(new Set([null]));
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
});

test("a snapshot that comes before the read does not make a running chat look like one without a host", async () => {
  open();
  await settle();
  leave();
  reload();
  const read = gate();
  host.gate = read.promise;
  open();
  await settle();
  frame({ type: "ready" });
  snapshot();
  await settle();
  expect(files.asked).toBe(0);
  expect(drawn.at(-1)).toBeNull();
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
});

test("a chat a terminal runs is unknown until its own files were read, and stays so when they cannot be", async () => {
  const read = gate();
  host = { pid: null, workers: [] };
  files = { workers: [helper()], gate: read.promise, asked: 0 };
  open();
  await settle();
  expect(files.asked).toBe(1);
  expect(drawn.at(-1)).toBeNull();
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
  // None in the files is an answer too.
  leave();
  files = { workers: [], asked: 0 };
  open();
  await settle();
  expect(drawn).toContainEqual(WORKS);
  expect(drawn.at(-1)).toEqual([]);
  leave();
  resetStore();
  files = { workers: [], down: true, asked: 0 };
  open();
  await settle();
  expect(drawn.at(-1)).toBeNull();
});

test("the new-chat box keeps who is busy over a page change, and not over a reload", async () => {
  let hero: HeroData;
  const Hero = () => { hero = useHeroData(); return null; };
  flushSync(() => root.render(<Hero />));
  await settle();
  expect([...hero!.busy!].sort()).toEqual(["claude", "coder"]);
  leave();
  host.gate = gate().promise;
  flushSync(() => root.render(<Hero />));
  expect([...hero!.busy!].sort()).toEqual(["claude", "coder"]);
  leave();
  reload();
  flushSync(() => root.render(<Hero />));
  expect(hero!.busy).toBeNull();
});

// Not read yet: every place says so on its own line, and none says who is free or that nobody works.
const CLAIMS = /free|all quiet|Nobody/i;
const names = ["coder", "tester"];
const division = { id: "default", name: "Default", implicit: true, manager: "manager", purpose: "", roster: names } as never;
const team = (workers: WorkerView[] | null): TeamProps => ({ team: division, bots: botsOf({ roster: names }, [], workers ?? [], {}), managerId: ID, workers, readOnly: true });
const run: RunData = { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true, call: "robin" }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] };
const html = (node: ReactNode) => renderToStaticMarkup(node);

test("the team's faces and its list say Not checked yet until the helpers were read", () => {
  for (const out of [html(<TeamFaces {...team(null)} />), html(<TeamView {...team(null)} />)]) {
    expect(out).toContain("Not checked yet");
    expect(out).not.toMatch(CLAIMS);
  }
  expect(html(<TeamView {...team([])} />)).toContain("all quiet");
});

test("the closed Working now card never counts who is free", () => {
  const bot = { taskId: "t1", name: "coder", nickname: "Cody", step: "Reading", since: "2026-12-26T10:00:00.000Z" };
  const two = { ...run, bots: [bot, { ...bot, taskId: "t2", name: "tester" }] };
  for (const [lang, nobody, working] of [["en", "Nobody", "2 working"], ["id", "Tidak ada", "2 bekerja"]] as const) {
    setCurrentLang(lang);
    const quiet = nowCard(run, team([]));
    expect([quiet.meta, quiet.facts.content]).toEqual([nobody, true]);
    expect(nowCard(two, team([])).meta).toBe(working);
  }
  setCurrentLang("en");
  expect(nowCard(two, team(null)).meta).toBe("2 working · Not checked yet");
  expect(nowCard(run, team(null)).meta).toBe("Not checked yet");
});

test("the team's own line says how many members are free, in both languages", () => {
  const line = (roster: string[], busy: number) => {
    const bots = botsOf({ roster }, [], roster.slice(0, busy).map((type) => helper({ type, taskId: type })), {});
    return html(<TeamFaces {...team([])} bots={bots} />).replace(/<[^>]*>/g, " ");
  };
  const three = ["coder", "tester", "reviewer"];
  expect(line(three, 3)).toContain("No team member is free");
  expect(line(three, 2)).toContain("1 team member is free");
  expect(line(["coder"], 0)).toContain("1 team member is free");
  expect(line(three, 1)).toContain("2 of 3 team members are free");
  expect(line(three, 0)).toContain("All 3 team members are free");
  setCurrentLang("id");
  expect(line(three, 3)).toContain("Tidak ada anggota tim yang luang");
  expect(line(three, 2)).toContain("1 anggota tim sedang luang");
  expect(line(three, 1)).toContain("2 dari 3 anggota tim sedang luang");
  expect(line(three, 0)).toContain("Semua 3 anggota tim sedang luang");
  setCurrentLang("en");
});

test("Working now says Not checked yet once, with a team or without", () => {
  expect(nowCard({ ...run, unread: true }, team(null)).meta).toBe("Not checked yet");
  expect(nowCard({ ...run, unread: true }, undefined).meta).toBe("Not checked yet");
  expect(nowCard(run, undefined).meta).toBe("Nobody");
  const body = html(<NowBody run={{ ...run, unread: true }} />);
  expect(body).toContain("Not checked yet");
  expect(body).not.toMatch(CLAIMS);
});

test("the new-chat box does not say everyone is free before who is busy was read", () => {
  const hero = { ...PLAIN, key: "default", agent: "manager", manager: { nickname: "Max", title: "Manager" }, bots: [] } as unknown as Hero;
  const box = (busy: ReadonlySet<string> | null) => html(<TeamHero hero={hero} cards={[]} onPick={() => {}} busy={busy} onAsk={() => {}} />);
  expect(box(null)).toContain("Not checked yet");
  expect(box(null)).not.toContain("Everyone is free");
  expect(box(new Set())).toContain("Everyone is free");
});

test("People does not say Nothing new before the chats were read", () => {
  expect(peopleMeta([], [], false)).toBe("Not checked yet");
  expect(peopleMeta([], [])).toBe("Nothing new");
});

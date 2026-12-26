// T-1774: after a reload the Workspace centre is drawn from what the tab kept: the new-chat box with its team, or the last chat.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { NewChat } from "../src/web/components/workspace.new.tsx";
import { workspaceHref } from "../src/web/components/workspace.rail.tsx";
import { resetStore, type Entry } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { fill } from "../src/web/lib/first.draw.ts";
import { useManagersLive, type ManagersLive } from "../src/web/lib/managers.live.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { useNewChatAgent } from "../src/web/lib/workspace.agent.use.ts";
import { useTeamData } from "../src/web/lib/workspace.team.ts";
import { useHeroData } from "../src/web/lib/workspace.hero.use.ts";
import { ManagerSessionPage } from "../src/web/pages/manager.session.page.tsx";
import { readLastChat, rememberChat, rememberRoot } from "../src/web/lib/workspace.restore.ts";
import { ManagersPage } from "../src/web/pages/managers.page.tsx";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const ROOT = { id: "/p", name: "Shop", path_display: "~/p" };
const division = { id: "web", name: "Web Shop Team", purpose: "Shops", manager: "manager", agent: "web-manager", implicit: false, roster: ["coder"], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null, projects: ["/p"] };
const TEAMS = { items: [division], pool: [], templates: [], limits: { warn: 8, max: 12 }, etag: "e1" };
const CHOICES = { divisions: [{ id: "web", name: "Web Shop Team", roster: ["coder"] }], projectDefault: "web" };
const row = { id: "m1", cwd: "/p", name: "Fix the cart", agent: "manager", mode: "chat", status: "waiting", pid: null, createdAt: "2026-12-26T10:00:00.000Z", restarts: [], transcriptPath: null };
const CHOICES_URL = "/api/managers/divisions?cwd=%2Fp";
const quiet = { on: () => () => {}, subscribe() {}, unsubscribe() {} } as unknown as ManagersSocket;

const entry = (url: string, data: unknown): Entry => ({ url, path: url.split("?", 1)[0]!, data, okAt: Date.now() });
const keptTeams = [entry("/api/divisions", TEAMS), entry(CHOICES_URL, CHOICES)];
const keptLists = [entry("/api/workspace/roots", { roots: [{ id: "/a", name: "Another", path_display: "~/a" }, ROOT] }), entry("/api/managers", { managers: [row], others: [], max: 5 })];

/** What the server says; a path that is not here gets no answer. */
let answers: Record<string, () => Response> = {};
let sent: string[] = [];
let replaced: string[] = [];
const open: { path: string; resolve: (res: Response) => void }[] = [];
let restore = () => {};
let undoProto = () => {};
const old = { fetch: globalThis.fetch, socket: globalThis.WebSocket, storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage") };
const saved = new Map<string, string>();

beforeAll(() => {
  restore = installTinyDom();
  const proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
  proto.setSelectionRange = () => {}; // the message box moves its cursor to the end of a filled text
  undoProto = () => { delete proto.setSelectionRange; };
  Object.assign(window.location, { hostname: "localhost", replace: (to: string) => void replaced.push(to) });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k), key: () => null, length: 0 } });
  globalThis.WebSocket = class { readyState = 0; send() {} close() {} } as unknown as typeof WebSocket; // never opens
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    sent.push(`${init?.method ?? "GET"} ${url}`);
    const path = url.split("?", 1)[0]!;
    if (path === "/api/session") return Promise.resolve(Response.json({ token: "test-only", write: true }));
    return new Promise<Response>((resolve) => {
      if (answers[path]) resolve(answers[path]());
      else open.push({ path, resolve });
    });
  }) as typeof fetch;
});

/**
 * Fails every read still waiting, and those their failing starts: a module's store keeps its running read and asks nothing
 * more while it is open, so one left here would leave the next test file waiting for ever.
 */
async function settle() {
  for (let round = 0; open.length; round++) {
    if (round === 20) throw new Error(`reads still start after 20 rounds: ${open.map((w) => w.path).join(", ")}`);
    for (const w of open.splice(0)) w.resolve(Response.json({ error: "busy" }, { status: 500 }));
    await Bun.sleep(5);
  }
}
beforeEach(() => { answers = {}; sent = []; replaced = []; saved.clear(); resetStore(); });
afterEach(async () => { await settle(); fill([]); });
afterAll(async () => {
  closeManagersSocket();
  await settle();
  resetStore();
  resetSession();
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  globalThis.fetch = old.fetch;
  globalThis.WebSocket = old.socket;
  delete (window.location as { replace?: unknown }).replace;
  undoProto();
  restore();
  if (old.storage) Object.defineProperty(globalThis, "localStorage", old.storage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

/** Answers the reads that wait and all later ones. */
async function answer(more: Record<string, () => Response>) {
  Object.assign(answers, more);
  for (const w of open.splice(0)) {
    if (answers[w.path]) w.resolve(answers[w.path]!());
    else open.push(w);
  }
  await Bun.sleep(30);
}
/** Waits for what a loaded machine may take longer over; the assertion after it says what is missing. */
async function until(done: () => boolean) {
  for (const end = Date.now() + 2_000; !done() && Date.now() < end; ) await Bun.sleep(5);
}
function draw(node: ReactNode) {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(node));
  return { box, text: () => box.textContent ?? "", leave: () => flushSync(() => root.unmount()) };
}
interface Node { childNodes: Node[]; getAttribute?: (k: string) => string | null; hasAttribute?: (k: string) => boolean }
function find(node: Node, label: string): Node | undefined {
  if (node.getAttribute?.("aria-label") === label) return node;
  for (const c of node.childNodes) { const hit = find(c, label); if (hit) return hit; }
  return undefined;
}
const sendOff = (box: unknown) => find(box as Node, "Send message")!.hasAttribute!("disabled");
const page = (query = "") => <WorkspacePage params={new URLSearchParams(query)} />;
const ok = (body: unknown) => () => Response.json(body);

test("a new chat shows the kept team at once, and Send waits until the teams are read", async () => {
  fill(keptTeams);
  let state: ReturnType<typeof useNewChatAgent>;
  function Box() {
    state = useNewChatAgent("/p", null);
    return <NewChat root={ROOT as never} agent={state.agent} agentWaits={state.waits} draft="Fix the cart" readOnly={false} onAgent={() => {}} onChat={() => {}} />;
  }
  const { box, text, leave } = draw(<Box />);
  await Bun.sleep(10);
  expect(text()).toContain("Web Shop Team");
  expect(state!).toMatchObject({ agent: "division:web", waits: true });
  expect(sendOff(box)).toBe(true);
  await answer({ "/api/managers/divisions": ok(CHOICES) });
  expect(state!.waits).toBe(false);
  expect(sendOff(box)).toBe(true); // the team itself is still from before
  await answer({ "/api/divisions": ok(TEAMS) });
  expect(sendOff(box)).toBe(false);
  leave();
});

test("a failed read of the teams holds nothing off, and a pick that needs no team never waits", async () => {
  fill(keptTeams);
  const seen: Record<string, ReturnType<typeof useNewChatAgent>> = {};
  const Probe = ({ param }: { param: string | null }) => { seen[String(param)] = useNewChatAgent("/p", param); return null; };
  const { leave } = draw(<><Probe param={null} /><Probe param="claude" /></>);
  expect(seen.null).toMatchObject({ agent: "division:web", waits: true });
  expect(seen.claude).toMatchObject({ agent: "claude", waits: false });
  await answer({ "/api/managers/divisions": () => Response.json({ error: "busy" }, { status: 500 }) });
  expect(seen.null).toMatchObject({ agent: "manager", waits: false }); // not the kept default team: it may be gone
  leave();
});

test("a failed read of the teams is asked again by itself", async () => {
  fill(keptTeams);
  let state: ReturnType<typeof useNewChatAgent>;
  let hero: ReturnType<typeof useHeroData>;
  const Probe = () => { state = useNewChatAgent("/p", null); hero = useHeroData(); return null; };
  const busy = () => Response.json({ error: "busy" }, { status: 500 });
  const { leave } = draw(<Probe />);
  await answer({ "/api/managers/divisions": busy, "/api/divisions": busy });
  expect(state!.agent).toBe("manager");
  answers["/api/managers/divisions"] = ok(CHOICES);
  answers["/api/divisions"] = ok({ ...TEAMS, items: [] });
  await Bun.sleep(1_200);
  expect(state!.agent).toBe("division:web");
  expect(hero!.snap?.items).toEqual([]);
  leave();
});

test("a chat drawn from the kept copy still offers Start host on the Team page when the host is down", async () => {
  fill([...keptLists, entry("cm:chat:m1", { rows: [{ id: "u1", role: "user", text: "turn 1", toolIds: [] }] })]);
  const { text, leave } = draw(<ManagerSessionPage id="m1" since="" range="30d" dataVersion={0} params={new URLSearchParams()} tiers={undefined as never} roles={undefined as never} />);
  await answer({ "/api/managers/m1": () => Response.json({ error: "host is not running", action: "start-host" }, { status: 503 }) });
  expect(text()).toContain("Start host");
  leave();
});

/** A bare link that lands from the kept lists, then follows the address it was sent to. */
function landed() {
  rememberRoot("/p");
  rememberChat("/p", "m1");
  fill([...keptTeams, ...keptLists]);
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(page()));
  const go = (query = "") => flushSync(() => root.render(page(query)));
  return { text: () => box.textContent ?? "", go, leave: () => flushSync(() => root.unmount()) };
}
const OTHER = { id: "/a", name: "Another", path_display: "~/a" };

test("a project that is gone by the read does not open its chat under another one", async () => {
  const at = landed();
  await Bun.sleep(5);
  at.go("root=%2Fp&chat=m1");
  replaced = [];
  await answer({ "/api/workspace/roots": ok({ roots: [OTHER] }), "/api/managers": ok({ managers: [row], others: [], max: 5 }) });
  expect(new Set(replaced)).toEqual(new Set([workspaceHref(undefined)]));
  expect(readLastChat("/a") ?? null).toBeNull();
  replaced = [];
  at.go();
  await Bun.sleep(20);
  expect(replaced).toEqual([]);
  at.leave();
});

test("a chat that is gone by the read ends on the project's new-chat box", async () => {
  const at = landed();
  await Bun.sleep(5);
  at.go("root=%2Fp&chat=m1");
  replaced = [];
  await answer({ "/api/workspace/roots": ok({ roots: [ROOT] }), "/api/managers": ok({ managers: [], others: [], max: 5 }) });
  expect(new Set(replaced)).toEqual(new Set([workspaceHref(undefined)]));
  expect(readLastChat("/p") ?? null).toBeNull();
  replaced = [];
  at.go();
  await Bun.sleep(20);
  expect(replaced).toEqual([]);
  expect(at.text()).toContain("Web Shop Team");
  at.leave();
});

test("teams kept for another project are not used for this one", async () => {
  fill(keptTeams);
  let state: ReturnType<typeof useNewChatAgent>;
  const Probe = ({ root }: { root: string }) => { state = useNewChatAgent(root, null); return null; };
  const root = createRoot(tinyBox());
  flushSync(() => root.render(<Probe root="/p" />));
  expect(state!.agent).toBe("division:web");
  flushSync(() => root.render(<Probe root="/a" />));
  expect(state!).toMatchObject({ agent: null, divisions: [] });
  flushSync(() => root.unmount());
});

test("the team beside a chat is there from the first draw", () => {
  fill(keptTeams);
  let data: ReturnType<typeof useTeamData>;
  const Probe = () => { data = useTeamData(undefined, true); return null; };
  const { leave } = draw(<Probe />);
  expect(data!.divisions?.items.map((d) => d.id)).toEqual(["web"]);
  leave();
});

test("a bare link without a last chat shows the last project's new-chat box at once, and a fresh list moves nothing", async () => {
  rememberRoot("/p");
  fill([...keptTeams, ...keptLists]);
  const { text, leave } = draw(page());
  expect(text()).toContain("Web Shop Team");
  await answer({ "/api/workspace/roots": ok({ roots: [ROOT] }), "/api/managers": ok({ managers: [row], others: [], max: 5 }) });
  expect(text()).toContain("Web Shop Team");
  expect(replaced).toEqual([]);
  leave();
});

test("a bare link lands in the last chat the kept list knows before anything is read", async () => {
  rememberRoot("/p");
  rememberChat("/p", "m1");
  fill([...keptTeams, ...keptLists]);
  const { leave } = draw(page());
  await Bun.sleep(5);
  expect(new Set(replaced)).toEqual(new Set([workspaceHref("/p", "m1")]));
  leave();
});

test("kept lists never forget a chat or stand in another project: both wait for the read", async () => {
  rememberRoot("/p");
  rememberChat("/p", "newer");
  fill([...keptTeams, ...keptLists]);
  const first = draw(page());
  await Bun.sleep(20);
  expect(replaced).toEqual([]);
  expect(readLastChat("/p")).toBe("newer");
  expect(first.text()).not.toContain("Web Shop Team");
  await answer({ "/api/workspace/roots": ok({ roots: [ROOT] }), "/api/managers": ok({ managers: [row], others: [], max: 5 }) });
  await until(() => !readLastChat("/p"));
  expect(readLastChat("/p") ?? null).toBeNull(); // read now, and really gone
  first.leave();

  answers = {};
  resetStore();
  rememberRoot("/made-since");
  fill([...keptTeams, ...keptLists]);
  const second = draw(page());
  await until(() => !!find(second.box as unknown as Node, "Connecting to your chat"));
  expect(find(second.box as unknown as Node, "Connecting to your chat")).toBeDefined();
  second.leave();
});

test("a kept list of managers never starts a stopped host; only one read on this visit counts", async () => {
  const hostStarts = () => sent.filter((s) => s === "POST /api/managers/host").length;
  let live: ManagersLive;
  function Probe() { live = useManagersLive(quiet); return <ManagersPage since="" range="30d" dataVersion={0} params={new URLSearchParams()} tiers={undefined as never} roles={undefined as never} />; }
  const down = () => Response.json({ error: "host is not running", action: "start-host" }, { status: 503 });
  fill(keptLists);
  const kept = draw(<Probe />);
  await answer({ "/api/managers": down });
  expect(live!.error).toBeDefined();
  expect(live!.data?.managers.length).toBe(1);
  expect(live!.read).toBe(false);
  expect(hostStarts()).toBe(0);
  kept.leave();

  answers["/api/managers"] = ok({ managers: [row], others: [], max: 5 });
  const after = draw(<Probe />);
  await Bun.sleep(30);
  expect(live!.read).toBe(true);
  expect(hostStarts()).toBe(0);
  answers["/api/managers"] = down;
  live!.reload();
  await Bun.sleep(30);
  expect(live!.read).toBe(true); // that list still counts when the host goes away later
  after.leave();
});

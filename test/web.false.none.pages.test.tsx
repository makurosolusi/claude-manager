// No page says "nothing" or "idle" about something it has not read (T-1774): the pages beside the header and Home.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { CentralProject, ManagerRecord } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { ParkedStep, RequestRow } from "../src/tasks/requests.types.ts";
import { CentralProjects } from "../src/web/components/central.projects.tsx";
import { InboxList } from "../src/web/components/inbox.list.tsx";
import { OverviewTable } from "../src/web/components/work.overview.page.tsx";
import { OverviewError } from "../src/web/components/overview.error.tsx";
import type { InboxLoad } from "../src/web/lib/inbox.conversations.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { resetManagerRows } from "../src/web/lib/managers.list.store.ts";
import type { PeersOverview } from "../src/web/lib/peers.client.ts";
import { loadError, NothingChosen } from "../src/web/pages/inbox.page.tsx";
import type { OverviewRow } from "../src/web/lib/work.overview.ts";
import { comingMeta, comingOf } from "../src/web/components/workspace.dock.coming.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { RETRY_WAITS_MS } from "../src/web/lib/read.retry.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { useCentralChat } from "../src/web/pages/central.page.tsx";
import { MemoryPage } from "../src/web/pages/memory.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const names = ["fetch", "location", "localStorage"] as const;
let real: (readonly [string, PropertyDescriptor | undefined])[] = [];
let restore = (): void => undefined;
let root: Root | null = null;
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
/** Every read is refused, with a reason of the server's own, so none is asked again by itself. */
const refused = async () => Response.json({ error: "no" }, { status: 403 });

beforeAll(() => {
  real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  restore = installTinyDom();
  put("fetch", refused);
  put("location", { protocol: "http:", host: "localhost", hostname: "localhost", hash: "", replace: () => {} });
  put("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetStore();
  put("fetch", refused);
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

test("Central: held manager rows do not call a project idle, and nothing is planned only after a read", () => {
  const project = { project: "shop", cwd: "/p/shop", openTasks: 0, manager: { id: "m1", status: "idle" } } as unknown as CentralProject;
  const rows = [{ id: "m1", status: "waiting" }] as unknown as ManagerRow[];
  resetManagerRows(); // no read on this visit: the list another test file read is still in the page-wide store
  const out = renderToStaticMarkup(<CentralProjects projects={[project]} more={0} rows={rows} needs={[]} now={Date.now()} unchecked onNavigate={() => {}} />);
  expect(out).toContain("Not checked yet");
  expect(out).not.toContain(">Idle<");
  const none = comingOf([], [], () => undefined, Date.now());
  expect(comingMeta(none, Date.now(), true)).toBe("Not checked yet");
  expect(comingMeta(none, Date.now())).toBe("Nothing planned");
});

test("Central: a chat that could not be found or started is asked for again by itself", async () => {
  let asks = 0;
  const ensure = async () => {
    if (++asks === 1) throw new FilesError("POST", "/api/central", 503, "busy");
    return { id: "c-new" } as ManagerRecord;
  };
  function Page() {
    const { id } = useCentralChat([], undefined, "write", ensure);
    return <p>chat {id}</p>;
  }
  const box = await draw(<Page />);
  await Bun.sleep(RETRY_WAITS_MS[0]! + 100);
  expect(asks).toBe(2);
  expect(box.textContent).toBe("chat c-new");
}, 10_000);

test("Inbox list: beside a failed read an empty list is not checked, not empty", () => {
  const list = (unread: boolean) => renderToStaticMarkup(<InboxList items={[]} show="all" unread={unread} />);
  expect(list(true)).toContain("Not checked yet");
  expect(list(true)).not.toContain("No conversations yet");
  expect(list(false)).toContain("No conversations yet");
});

test("Inbox pane: a partly failed read is not checked, never all clear or no people", () => {
  const data = (failed: string[]): InboxLoad => ({ conversations: [], waiting: 0, refused: false, failed });
  const peers = { contacts: [] } as unknown as PeersOverview;
  for (const out of [
    renderToStaticMarkup(<NothingChosen data={data(["Telegram"])} peers={peers} show="all" />),
    renderToStaticMarkup(<NothingChosen data={data([])} peers={peers} show="all" unread />),
  ]) {
    expect(out).toContain("Not checked yet");
    expect(out).toContain("could not be read");
    expect(out).not.toContain("Nothing needs you");
    expect(out).not.toContain("No people yet");
  }
});

test("Inbox error line: plain words in front, the raw text kept, a server sentence shown", () => {
  const away = loadError(new TypeError("Failed to fetch"));
  expect(away).toEqual({ text: "Couldn't load the inbox. The app is not answering; it tries again by itself.", raw: "Failed to fetch" });
  expect(loadError(new TypeError("x is undefined"))).toEqual({ text: "Couldn't load the inbox. Something went wrong.", raw: "x is undefined" });
  expect(loadError(new ManagersApiError("GET", "/api/x", 409, "The list changed")).text).toBe("Couldn't load the inbox. The list changed. Try again.");
});

test("overview error: plain words in both languages, the raw message only in the tooltip", () => {
  const show = (message: string) => renderToStaticMarkup(<OverviewError message={message} onRetry={() => {}} />);
  const away = show("GET /api/overview failed: network error (Failed to fetch)");
  expect(away).toContain('title="GET /api/overview failed: network error (Failed to fetch)"');
  expect(away).toContain(">The app is not answering; it tries again by itself.<");
  expect(show("GET /api/overview failed (500): boom")).toContain(">Something went wrong.<");
  expect(show("This page is open only on your computer")).toContain(">This page is open only on your computer<");
  setCurrentLang("id");
  const id = show("GET /api/overview failed (502): Bad Gateway");
  expect(id).toContain("Tidak bisa memuat ringkasan.");
  expect(id).toContain("Aplikasi tidak menjawab");
  expect(id).toContain("Coba lagi");
});

test("work overview: Not checked yet stays on one line, and the Machine column is reserved", () => {
  const row = { key: "a", machine: "This machine", remote: false, managerId: "a", name: "Asep", project: "web", board: { stalled: false, debt: 0, done: 0, total: 0 }, href: null } as unknown as OverviewRow;
  const out = renderToStaticMarkup(<OverviewTable rows={[row]} unchecked several />);
  expect(out).toContain('<span class="whitespace-nowrap text-muted-foreground">Not checked yet</span>');
  expect(out).toContain("Machine");
});

// The type check is what fails here if `step` leaves the request's own types again.
test("a request row carries its parked step by itself", () => {
  const step: ParkedStep = { id: 7, status: "blocked" };
  const row: Pick<RequestRow, "step"> = { step };
  expect(row.step).toEqual({ id: 7, status: "blocked" });
});

const draw = async (node: ReactNode) => {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(node));
  await Bun.sleep(20);
  return box;
};

test("memory: a failed list read says it could not check, never that there is no memory yet", async () => {
  const box = await draw(<MemoryPage dataVersion={0} />);
  expect(box.textContent).toContain("Couldn't check the project memory.");
  expect(box.textContent).not.toContain("No project memory yet");
});

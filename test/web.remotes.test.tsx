import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ForwardView, NodeSummary } from "../src/nodes/nodes.view.types.ts";
import { RemoteAddWizard } from "../src/web/components/remote.add.wizard.tsx";
import { RemoteCard } from "../src/web/components/remote.card.tsx";
import { LatencySpark } from "../src/web/components/remote.card.tunnel.tsx";
import { RemoteForwards, portHint } from "../src/web/components/remote.forwards.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { kindTone, RemoteReports } from "../src/web/components/remote.reports.tsx";
import { RemoteSkeleton } from "../src/web/components/remote.skeleton.tsx";
import { RemotesEmpty } from "../src/web/components/remotes.empty.tsx";
import { RemotesFilterBar, RemotesSummaryStrip } from "../src/web/components/remotes.summary.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { remotesLine, visibleRemotes } from "../src/web/lib/remotes.view.ts";
import { buildForwardPatch } from "../src/web/components/remote.forward.stats.tsx";
import { fmtBytes } from "../src/web/lib/machine.ts";
import { addForward, checkPort, fmtAgo, patchForward, mergeForwards, forwardState, forwardUrl, parsePortText, removeForward } from "../src/web/lib/remotes.forwards.ts";
import { withHome } from "../src/web/lib/remotes.address.ts";

const node = (over: Partial<NodeSummary> = {}): NodeSummary => ({ name: "build-box", alias: "bb", state: "ok", online: true, version: "1.4.0", protocol: 1, mismatch: false, lastSeenAt: Date.now() - 120_000, lastError: null, unacked: 0, blockers: 0, asks: 0, remote: null, ...over });
const fwd = (over: Partial<ForwardView> = {}): ForwardView => ({ node: "build-box", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 3000, label: null, state: "connected", reason: null, nextRetryAt: null, listening: true, blocked: null, suggested: null, ...over });
const notify = () => {};

describe("remote card", () => {
  const html = (n: NodeSummary, f: ForwardView[] | null = []) => renderToStaticMarkup(<RemoteCard node={n} tunnel={undefined} hostRunning forwards={f} notify={notify} onChanged={notify} />);
  test("the collapsed row shows health, version, last seen, forwards and unread", () => {
    const out = html(node({ unacked: 3, blockers: 1 }), [fwd(), fwd({ localPort: 3001 })]);
    expect(out).toContain("build-box");
    expect(out).toContain("v1.4.0");
    expect(out).toContain("2m ago");
    expect(out).toContain('aria-label="Blocked"');
    expect(out).toContain("3 unread");
    expect(out).toContain("2 forwards");
    expect(html(node(), [fwd()])).toContain("1 forward<");
    expect(html(node(), [])).not.toContain("0 forwards");
    expect(out).toContain('aria-expanded="false"');
  });
  test("a version behind this laptop carries a drift warning, and healthy remotes do not", () => {
    expect(html(node({ drift: "behind" }))).toContain("Older than this laptop");
    expect(html(node())).not.toContain("Older than this laptop");
    expect(html(node())).toContain('aria-label="Healthy"');
  });
  test("health has its picture in its tone", () => {
    expect(html(node())).toMatch(/text-tone-success-fg"><svg[^>]*lucide-server /);
    expect(html(node({ blockers: 1 }))).toMatch(/aria-label="Blocked"[^>]*><svg[^>]*lucide-triangle-alert/);
    expect(html(node({ online: false }))).toContain("lucide-server-off");
  });
});

describe("forwards", () => {
  const out = (f: ForwardView[] | null) => renderToStaticMarkup(<RemoteForwards node="build-box" forwards={f} notify={notify} />);
  test("an older engine gets the restart notice and no add row", () => {
    const o = out(null);
    expect(o).toContain("Restart the engine");
    expect(o).not.toContain("Add forward");
  });
  test("a row links to http://localhost:L, can be copied and shows its state", () => {
    const o = out([fwd()]);
    expect(o).toContain('href="http://localhost:3000"');
    expect(o).toContain('aria-label="Copy http://localhost:3000"');
    expect(o).toContain("Forwarding");
    expect(o).toContain("Add forward");
  });
  test("not listening warns, and a port in use offers the suggested port", () => {
    expect(out([fwd({ listening: false })])).toContain("Nothing answers on that port");
    const busy = out([fwd({ state: "down", blocked: "port-in-use", suggested: 3002 })]);
    expect(busy).toContain("Port in use, use 3002");
    expect(forwardState(fwd({ blocked: "port-in-use" })).text).toBe("Port in use");
  });
  test("an empty list explains what a forward is", () => expect(out([])).toContain("None yet"));
  test("portHint says free, in use with a suggestion, or invalid", () => {
    expect(portHint({ kind: "done", check: { port: 3000, free: true, suggested: null } })?.bad).toBe(false);
    expect(portHint({ kind: "done", check: { port: 3000, free: false, suggested: 3001 } })?.text).toContain("3001 is free");
    expect(portHint({ kind: "invalid" })?.bad).toBe(true);
    expect(portHint({ kind: "idle" })).toBeNull();
  });
  test("parsePortText accepts 1024-65535 only", () => {
    expect([parsePortText("3000"), parsePortText(" 8080 "), parsePortText("80"), parsePortText("70000"), parsePortText("30a")]).toEqual([3000, 8080, null, null, null]);
    expect(forwardUrl(3000)).toBe("http://localhost:3000");
  });
});

describe("forward stats, edit and pause", () => {
  const out = (f: ForwardView[]) => renderToStaticMarkup(<RemoteForwards node="build-box" forwards={f} notify={notify} />);
  const stats = { since: 0, connections: 12, active: 2, lastAccessAt: Date.now() - 300_000, bytesIn: 1536, bytesOut: 5 * 1024 * 1024, errors: 3, refused: 1, lastError: "connect refused", clients: [{ from: "127.0.0.1:53122", at: Date.now(), endedAt: null, bytesIn: 10, bytesOut: 20, error: null }] };
  test("a row shows connections, bytes, last access, errors, refused and the client list toggle", () => {
    const o = out([fwd({ stats })]);
    expect(o).toContain("2 active / 12 total");
    expect(o).toContain("1.5 KB");
    expect(o).toContain("5.0 MB");
    expect(o).toContain("5m ago");
    expect(o).toContain("Refused");
    expect(o).toContain("Last error: connect refused");
    expect(o).toContain("Last 1 client");
    expect(o).toContain('aria-label="Pause forward 3000"');
    expect(o).toContain('aria-label="Edit forward 3000"');
  });
  test("a paused forward says Paused and offers Resume", () => {
    const o = out([fwd({ paused: true })]);
    expect(o).toContain("Paused");
    expect(o).toContain('aria-label="Resume forward 3000"');
    expect(forwardState(fwd({ paused: true, blocked: "port-in-use" })).text).toBe("Paused");
  });
  test("bytes and times read in plain units", () => {
    expect([0, 1023, 1024, 10 * 1024, 3 * 1024 ** 3].map(fmtBytes)).toEqual(["0 B", "1023 B", "1.0 KB", "10.0 KB", "3.0 GB"]);
    expect(fmtAgo(null, 1000)).toBe("never");
    expect(fmtAgo(1000, 1000)).toBe("just now");
  });
  test("the edit form sends only changed fields and rejects bad ports", () => {
    const f = fwd();
    expect(buildForwardPatch(f, "3001", "127.0.0.1", "3000")).toEqual({ patch: { localPort: 3001 } });
    expect(buildForwardPatch(f, "3000", "", "8080")).toEqual({ patch: { remotePort: 8080 } });
    expect(buildForwardPatch(f, "3000", "db", "3000")).toEqual({ patch: { remoteHost: "db" } });
    expect(buildForwardPatch(f, "3000", "", "3000", " web ")).toEqual({ patch: { label: "web" } });
    expect(buildForwardPatch({ ...f, label: "web" }, "3000", "", "3000", "")).toEqual({ patch: { label: null } });
    expect(buildForwardPatch(f, "80", "", "3000")).toHaveProperty("error");
    expect(buildForwardPatch(f, "3000", "", "x")).toHaveProperty("error");
    expect(buildForwardPatch(f, "3000", "", "3000")).toEqual({ error: "Nothing changed." });
  });
  test("patchForward hits the PATCH route", async () => {
    const real = globalThis.fetch;
    const seen: { url: string; method: string; body: unknown }[] = [];
    resetSession();
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/session") return Response.json({ token: "t" });
      seen.push({ url: String(url), method: init?.method ?? "GET", body: init?.body });
      return Response.json({ forward: fwd() });
    }) as typeof fetch;
    try { await patchForward("a b", 3000, { paused: true }); await patchForward("a b", 3000, { localPort: 3002 }); } finally { globalThis.fetch = real; resetSession(); }
    expect(seen).toEqual([{ url: "/api/remotes/a%20b/forwards/3000", method: "PATCH", body: JSON.stringify({ paused: true }) }, { url: "/api/remotes/a%20b/forwards/3000", method: "PATCH", body: JSON.stringify({ localPort: 3002 }) }]); // "use port N" is this one request, not a remove then an add
  });
});

describe("forwards client", () => {
  const real = globalThis.fetch;
  let seen: { url: string; method: string; body: string | null }[] = [];
  beforeEach(() => {
    resetSession();
    seen = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/session") return Response.json({ token: "t" });
      seen.push({ url: u, method: init?.method ?? "GET", body: (init?.body as string | undefined) ?? null });
      return Response.json({ port: 3000, free: true, suggested: null });
    }) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = real; resetSession(); });
  test("add, remove and check hit the forwards routes with encoded names", async () => {
    await addForward("a b", { localPort: 3000, remotePort: 80 });
    await removeForward("a b", 3000);
    expect((await checkPort(3000)).free).toBe(true);
    expect(seen).toEqual([
      { url: "/api/remotes/a%20b/forwards", method: "POST", body: JSON.stringify({ localPort: 3000, remotePort: 80 }) },
      { url: "/api/remotes/a%20b/forwards/3000", method: "DELETE", body: null },
      { url: "/api/remotes/_ports/3000", method: "GET", body: null },
    ]);
  });
});

describe("merged forwards and the add form", () => {
  test("live rows win but take the stored label; stored-only rows stay, sorted by port", () => {
    const live = [fwd({ localPort: 3001, label: null }), fwd({ localPort: 3005, label: "live" })];
    const stored = [fwd({ localPort: 3001, label: "api", state: "stopped" }), fwd({ localPort: 3000, state: "stopped" }), fwd({ localPort: 3005, label: "old" })];
    const m = mergeForwards(live, stored);
    expect(m.map((f) => [f.localPort, f.label, f.state])).toEqual([[3000, null, "stopped"], [3001, "api", "connected"], [3005, "live", "connected"]]);
    expect(mergeForwards(null, stored)).toHaveLength(3);
    expect(mergeForwards(null, [])).toEqual([]);
  });
  test("the add form has labelled optional Remote host and Label inputs", () => {
    const o = renderToStaticMarkup(<RemoteForwards node="build-box" forwards={[]} notify={notify} />);
    expect(o).toContain("Remote host (optional)");
    expect(o).toContain('placeholder="127.0.0.1"');
    expect(o).toContain("Label (optional)");
  });
  test("add sends the remote host and label only when given", async () => {
    const real = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "/api/session") return Response.json({ token: "t" });
      bodies.push(String(init?.body));
      return Response.json({ forward: fwd() });
    }) as typeof fetch;
    try {
      resetSession();
      await addForward("n", { localPort: 3000, remotePort: 80, remoteHost: "db", label: "database" });
      expect(bodies[0]).toBe(JSON.stringify({ localPort: 3000, remotePort: 80, remoteHost: "db", label: "database" }));
    } finally { globalThis.fetch = real; resetSession(); }
  });
});

describe("reports, wizard, summary and the rest", () => {
  test("reports start by loading, with a filter row and Mark all read", () => {
    const o = renderToStaticMarkup(<RemoteReports name="build-box" unread={2} now={Date.now()} notify={notify} onChanged={notify} />);
    expect(o).toContain("Loading reports");
    expect(o).toContain("Unread only");
    expect(o).toContain("Mark all read");
    expect(kindTone("blocker")).toBe("danger");
    expect(kindTone("whatever")).toBe("neutral");
  });
  test("the wizard begins at the ssh address with Test connection disabled", () => {
    const o = renderToStaticMarkup(<RemoteAddWizard notify={notify} onAdded={notify} onClose={notify} />);
    expect(o).toContain("Test connection");
    expect(o).toMatch(/<button[^>]*disabled=""[^>]*>Test connection/);
    expect(o).not.toContain("Save");
    expect(o).toContain('autofocus=""');
  });
  test("in Indonesian the card, filters and empty page read in Indonesian", () => {
    setCurrentLang("id");
    try {
      const bar = renderToStaticMarkup(<RemotesFilterBar query="" onQuery={notify} filter="all" onFilter={notify} onAdd={notify} shown={1} total={3} online={2} attention={1} />);
      for (const s of ["Cari remote", "Perlu Anda","1 dari 3", "Tambah remote"]) expect(bar).toContain(s);
      expect(renderToStaticMarkup(<RemotesEmpty onAdd={notify} />)).toContain("Belum ada remote");
      expect(renderToStaticMarkup(<RemoteCard node={node({ unacked: 2 })} tunnel={undefined} hostRunning forwards={[]} notify={notify} onChanged={notify} />)).toContain("2 belum dibaca");
    } finally { setCurrentLang("en"); }
  });
  test("a filter bar with no remotes draws no chips", () => {
    expect(renderToStaticMarkup(<RemotesFilterBar query="" onQuery={notify} filter="all" onFilter={notify} onAdd={notify} shown={0} total={0} online={0} attention={0} />)).not.toContain("aria-pressed");
  });
  test("the summary strip and the sticky bar show the counts, filters and search", () => {
    const strip = renderToStaticMarkup(<RemotesSummaryStrip summary={{ remotes: 3, online: 2, unread: 5, blockers: 1 }} filter="all" onFilter={notify} searching={false} onClear={notify} />);
    for (const s of ["Remotes", "Online", "Unread reports", "Blockers"]) expect(strip).toContain(s);
    const bar = renderToStaticMarkup(<RemotesFilterBar query="" onQuery={notify} filter="online" onFilter={notify} onAdd={notify} shown={1} total={3} online={2} attention={1} />);
    expect(bar).toContain("sticky");
    expect(bar).toContain("1 of 3");
    expect(bar).toContain('aria-pressed="true"');
    expect(bar).toContain("Needs you");
  });
  test("without any remote there are no zero counters and no summary line", () => {
    const none = { remotes: 0, online: 0, unread: 0, blockers: 0 };
    expect(renderToStaticMarkup(<RemotesSummaryStrip summary={none} filter="all" onFilter={notify} searching={false} onClear={notify} />)).toBe("");
    expect(remotesLine(none)).toBeUndefined();
  });
  test("tiles filter the list: pressed while on, zero trouble left out, nothing to filter is plain text", () => {
    const strip = (summary: Parameters<typeof RemotesSummaryStrip>[0]["summary"], filter: "all" | "blocked" = "all", searching = false) =>
      renderToStaticMarkup(<RemotesSummaryStrip summary={summary} filter={filter} onFilter={notify} searching={searching} onClear={notify} />);
    const quiet = strip({ remotes: 2, online: 0, unread: 0, blockers: 0 });
    expect(quiet).not.toContain("<button");
    expect(quiet).not.toContain("Unread reports");
    expect(quiet).not.toContain("Blockers");
    const busy = strip({ remotes: 2, online: 1, unread: 3, blockers: 1 }, "blocked");
    expect(busy.match(/<button/g)).toHaveLength(4);
    expect(busy.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(busy.match(/aria-pressed="false"/g)).toHaveLength(2);
    expect(strip({ remotes: 2, online: 0, unread: 0, blockers: 0 }, "all", true).match(/<button/g)).toHaveLength(1);
    expect(strip({ remotes: 2, online: 1, unread: 0, blockers: 0 }, "blocked")).toContain("Blockers"); // on: stays so it can be cleared
    const nodes = [node({ name: "a", unacked: 1 }), node({ name: "b", blockers: 2 })];
    expect(visibleRemotes(nodes, new Map(), "", "unread").map((n) => n.name)).toEqual(["a"]);
    expect(visibleRemotes(nodes, new Map(), "", "blocked").map((n) => n.name)).toEqual(["b"]);
    expect(renderToStaticMarkup(<RemotesFilterBar query="" onQuery={notify} filter="unread" onFilter={notify} onAdd={notify} shown={1} total={2} online={2} attention={1} />)).toContain("Unread reports");
  });
  test("the empty state lists three steps; the skeleton is hidden from screen readers", () => {
    expect(renderToStaticMarkup(<RemotesEmpty onAdd={notify} />).match(/<li>/g)).toHaveLength(3);
    expect(renderToStaticMarkup(<RemoteSkeleton />)).toContain('aria-hidden="true"');
  });
  test("with hosts to pick, the steps fold behind What it needs and the wizard offers each name", () => {
    expect(renderToStaticMarkup(<RemotesEmpty onAdd={notify} />)).not.toContain("<details");
    const empty = renderToStaticMarkup(<RemotesEmpty hasHosts onAdd={notify} />);
    expect(empty).toContain("What it needs");
    expect(empty).toContain("<details");
    const wizard = renderToStaticMarkup(<RemoteAddWizard hosts={["build-box", "web-1"]} notify={notify} onAdded={notify} onClose={notify} />);
    expect(wizard.match(/aria-pressed="false"/g)).toHaveLength(2);
    expect(wizard).toContain("web-1");
  });
  test("the latency sparkline names its median and misses; withHome adds the laptop port", () => {
    expect(renderToStaticMarkup(<LatencySpark history={[10, null, 30]} />)).toContain("median 30 ms, 1 missed");
    expect(renderToStaticMarkup(<LatencySpark history={[]} />)).toBe("");
    expect(withHome("http://a.localhost:5858/", 5757)).toBe("http://a.localhost:5858/?home=5757");
    expect(withHome("http://a.localhost:5858/", "")).toBe("http://a.localhost:5858/");
  });
});

describe("reports mark-done label", () => {
  test("unfiltered it says Mark all read", () => {
    const o = renderToStaticMarkup(<RemoteReports name="build-box" unread={2} now={Date.now()} notify={notify} onChanged={notify} />);
    expect(o).toContain("Mark all read");
  });
});

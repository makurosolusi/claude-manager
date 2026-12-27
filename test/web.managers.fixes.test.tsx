import { afterEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SummaryStrip } from "../src/web/components/managers.summary.tsx";
import { managerFace } from "../src/web/components/managers.persona.ts";
import { useBudget } from "../src/web/lib/smart.client.ts";
import { LIST_POLL_MS } from "../src/web/lib/managers.live.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { HealthItem } from "../src/server/managers.types.ts";
import { NewManagerDialog } from "../src/web/components/managers.new.dialog.tsx";
import { FIELDS_SAY } from "../src/web/components/managers.new.words.ts";
import { ManagerList } from "../src/web/components/managers.list.tsx";
import { ManagerPeek }from "../src/web/components/managers.peek.tsx";
import { Topbar } from "../src/web/components/shell.topbar.tsx";
import { HostDownPanel } from "../src/web/components/managers.states.tsx";
import { Breadcrumb } from "../src/web/components/shell.breadcrumb.tsx";
import type { Range } from "../src/web/lib/range.ts";
import { reasonOf } from "../src/web/lib/managers.reason.ts";
import type { RowCtl } from "../src/web/lib/managers.row.use.ts";
import { unifiedRows } from "../src/web/lib/managers.unified.ts";

afterEach(() => setCurrentLang("en"));
const noop = () => {};

const rec = { id: "shop", cwd: "/Users/dev/code/shop", projectKey: "shop", brainKey: "shop", agent: "manager", mode: "chat", pinned: false, status: "exited", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: "2026-11-28T10:05:00.000Z", pid: null, restarts: [], exit: { reason: "missing-transcript", at: "2026-11-28T10:05:00.000Z" } } as unknown as ManagerRecord;
const health = { shop: { code: "session-missing", severity: "warn", message: "", primaryAction: { label: "", verb: "recover", args: { how: "vault" } } } } as unknown as Record<string, HealthItem>;

describe("breadcrumb of a manager whose name is not known", () => {
  test("says Manager, never the raw id", () => {
    const id = "0b9c2f4e-1111-4222-8333-944455556666";
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      const html = renderToStaticMarkup(<Breadcrumb path={`/managers/${id}`} range={"7d" as Range} />);
      expect(html).toContain(">Manager</span>");
      expect(html).not.toContain(id);
    }
  });
});

describe("menu button and new manager form", () => {
  test("the menu button is named in the owner's language", () => {
    setCurrentLang("id");
    const html = renderToStaticMarkup(<Topbar route={{ path: "/", params: new URLSearchParams() }} range={"7d" as Range} meta={undefined} dataVersion={0} menuOpen={false} onMenu={noop} onSearch={noop} />);
    expect(html).toContain('aria-label="Buka menu"');
  });

  test("without a division to pick, the dialog's agent hint does not mention one", async () => {
    const restore = installTinyDom();
    const realFetch = globalThis.fetch;
    // What the dialog and its selects ask of an element beyond the tiny page.
    const element = Object.getPrototypeOf(tinyBox()) as { showModal?: () => void; focus?: () => void };
    let focused = "";
    Object.assign(element, { showModal: () => {}, focus(this: { nodeName: string }) { focused ||= this.nodeName; } });
    const box = tinyBox();
    const root = createRoot(box);
    try {
      const agents = [{ name: "coder", status: "enabled" }, { name: "off-one", status: "disabled" }];
      globalThis.fetch = (async (input: RequestInfo | URL) => Response.json(String(input).includes("divisions") ? { divisions: [] }
        : { items: String(input).includes("/api/agents") ? agents : [] })) as typeof fetch;
      flushSync(() => root.render(<NewManagerDialog open onClose={noop} managers={[]} since="7d" range="7d" onStarted={noop} />));
      await Bun.sleep(50);
      expect(box.textContent).toContain("Agent");
      // The agent is picked from the enabled ones, not typed.
      expect(box.textContent).toContain("coder");
      expect(box.textContent).not.toContain("off-one");
      expect(focused).toBe("SELECT");
      expect(box.textContent).not.toContain(FIELDS_SAY().agentHint("manager"));
    } finally {
      flushSync(() => root.unmount());
      delete element.showModal;
      delete element.focus;
      globalThis.fetch = realFetch;
      await Bun.sleep(20); // React's last scheduled pass still reads `window`.
      restore();
    }
  });
});

describe("peek of a manager whose transcript is lost", () => {
  const [row] = unifiedRows({ managers: [rec], others: [], now: Date.parse("2026-11-28T10:06:00Z"), home: "/Users/dev" }).saved;
  const peek = (canWrite: boolean) => renderToStaticMarkup(
    <ManagerPeek row={row!} teams={[]} onClose={noop} health={health} selfWork={{}} ctl={{ busyId: null, health: noop } as unknown as RowCtl} canWrite={canWrite} />);

  test("gives the row's reason and restore button in both languages", () => {
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      const want = reasonOf(row!.status, health.shop)!;
      expect(peek(true)).toContain(want.text);
      expect(peek(true)).toContain(want.action!.label);
      expect(peek(true)).not.toContain(lang === "en" ? "will wake it" : "membangunkannya");
    }
  });

  test("read-only shows the reason without the button", () => {
    expect(peek(false)).toContain("Transcript missing");
    expect(peek(false)).not.toContain("Restore from vault");
  });
});

describe("saved managers table", () => {
  // Pixels cannot be measured without a browser: this holds what lets the columns shrink.
  test("keeps all eight columns and lets long text wrap", () => {
    const [row] = unifiedRows({ managers: [rec], others: [], now: Date.parse("2026-11-28T10:06:00Z"), home: "/Users/dev" }).saved;
    const html = renderToStaticMarkup(<ManagerList rows={[{ ...row!, division: "Frontend" }]} caption="Saved" canWrite ctl={{ busyId: null, pending: {}, health: noop } as unknown as RowCtl} ask={noop as never} health={health} selfWork={{}} busyId={null} onContinue={noop} />);
    const table = html.slice(0, html.indexOf("</table>"));
    expect(table.match(/<th /g)).toHaveLength(8);
    expect(table).toContain('title="Frontend"');
    expect(table).toContain("[&amp;_.truncate]:whitespace-normal");
    expect(table).not.toContain("max-w-[20rem]");
    // The health line keeps its button under the sentence.
    expect(table).toContain("Crashed · Transcript missing");
    expect(table).toContain('data-variant="link"');
  });

  test("leaves the Division column out when no row has a division", () => {
    const [row] = unifiedRows({ managers: [rec], others: [], now: Date.parse("2026-11-28T10:06:00Z"), home: "/Users/dev" }).saved;
    const html = renderToStaticMarkup(<ManagerList rows={[{ ...row!, division: null }]} caption="Saved" canWrite ctl={{ busyId: null, pending: {}, health: noop } as unknown as RowCtl} ask={noop as never} health={{}} selfWork={{}} busyId={null} onContinue={noop} />);
    expect(html.slice(0, html.indexOf("</table>")).match(/<th /g)).toHaveLength(7);
  });
});

describe("a division manager's line", () => {
  test("is worded in the owner's language", () => {
    expect(managerFace("frontend-manager", "shop", [], "Frontend").line).toBe("Frontend manager · shop");
    setCurrentLang("id");
    expect(managerFace("frontend-manager", "shop", [], "Frontend").line).toBe("Manager Frontend · shop");
  });
});

test("Needs you has its own icon; the green check is only for nothing waiting", () => {
  const tile = (attention: { key: string; text: string; href: string }[]) => renderToStaticMarkup(<SummaryStrip host="running" attention={attention} canWrite />);
  const calm = tile([]);
  expect(calm.match(/lucide-circle-question-mark/g)).toHaveLength(1);
  expect(calm.match(/lucide-circle-check\b/g)).toHaveLength(1);
  const busy = tile([{ key: "a", text: "2 questions", href: "#/managers/needs-you" }]);
  expect(busy.match(/lucide-circle-question-mark/g)).toHaveLength(1);
  expect(busy).not.toMatch(/lucide-circle-check\b/);
});

describe("today's cost that could not be read", () => {
  test("shows a dash and why, never Loading or $0", () => {
    const html = renderToStaticMarkup(<SummaryStrip host="running" attention={[]} canWrite costFailed />);
    expect(html).toContain(">—</span>");
    expect(html).toContain("trying again");
    expect(html).not.toContain("Loading");
    expect(html).not.toContain("$0");
  });

  test("is read again with the page's refresh until it answers", async () => {
    const restore = installTinyDom();
    const old = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
    const polls: (() => void)[] = [];
    let reads = 0;
    let seen: ReturnType<typeof useBudget> | undefined;
    const Probe = () => { seen = useBudget(); return null; };
    const root = createRoot(tinyBox());
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        if (!String(input).includes("/api/budget")) return Response.json({});
        return ++reads === 1 ? Response.json({ error: "busy" }, { status: 500 }) : Response.json({ state: { spentTodayUsd: 2 }, settings: { enabled: false } });
      }) as typeof fetch;
      globalThis.setTimeout = ((fn: () => void, ms?: number) => (ms === LIST_POLL_MS ? polls.push(fn) : old.setTimeout(fn, ms))) as typeof setTimeout;
      flushSync(() => root.render(<Probe />));
      await Bun.sleep(30);
      expect(seen!.error).toBeDefined();
      expect(polls).toHaveLength(1);
      polls[0]!();
      await Bun.sleep(30);
      expect(seen!.view?.state.spentTodayUsd).toBe(2);
      expect(seen!.error).toBeUndefined();
    } finally {
      flushSync(() => root.unmount());
      closeManagersSocket();
      Object.assign(globalThis, old);
      await Bun.sleep(20);
      restore();
    }
  });
});

describe("stopped by the owner", () => {
  test("the title says who stopped it, the text only what follows", () => {
    const html = () => renderToStaticMarkup(<HostDownPanel cause="x" canWrite busy={false} onStart={noop} stoppedByOwner />);
    expect(html()).toContain("Host stopped by you");
    expect(html()).toContain("No manager works or answers until you start it.");
    expect(html()).not.toContain("You stopped");
    setCurrentLang("id");
    expect(html()).toContain("Anda menghentikan layanan latar aplikasi");
    expect(html()).toContain("Tidak ada manager yang bekerja atau menjawab sampai Anda menjalankannya.");
    expect(html()).not.toContain("Anda menghentikannya");
  });
});

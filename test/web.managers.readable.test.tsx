import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ColumnMenu } from "../src/web/components/column.menu.tsx";
import { liveColumns } from "../src/web/components/live.columns.tsx";
import { managerFace } from "../src/web/components/managers.persona.ts";
import { ManagersView } from "../src/web/components/managers.view.tsx";
import { levelNote, overrideLabel, spentText, todayText } from "../src/web/lib/budget.model.ts";
import { HomeSeen } from "../src/web/lib/home.workers.ts";
import { sayWarning } from "../src/web/lib/host.say.ts";
import { confirmWords } from "../src/web/lib/managers.actions.ts";
import { reasonOf } from "../src/web/lib/managers.reason.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { titleFor } from "../src/web/lib/tab.status.ts";
import { ReasonLine } from "../src/web/components/managers.cells.tsx";
import { ManagerList } from "../src/web/components/managers.list.tsx";
import type { RowCtl } from "../src/web/lib/managers.row.use.ts";
import { unifiedRows } from "../src/web/lib/managers.unified.ts";

afterEach(() => setCurrentLang("en"));
const noop = () => {};

const rec = { id: "shop", cwd: "/Users/dev/code/shop", projectKey: "shop", brainKey: "shop", agent: "manager", mode: "chat", pinned: false, status: "exited", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: "2026-11-28T10:05:00.000Z", pid: null, restarts: [], exit: { reason: "missing-transcript", at: "2026-11-28T10:05:00.000Z" } } as unknown as ManagerRecord;
/** `unchecked`: a running row this visit has not read yet. */
const list = (unchecked = false) => {
  const [row] = unifiedRows({ managers: [rec], others: [], now: Date.parse("2026-11-28T10:06:00Z"), home: "/Users/dev" }).saved;
  return renderToStaticMarkup(<HomeSeen value={{ stale: unchecked, unread: new Set() }}>
    <ManagerList rows={[{ ...row!, running: unchecked }]} caption="Saved" canWrite ctl={{ busyId: null, pending: {}, health: noop } as unknown as RowCtl} ask={noop as never} health={{}} selfWork={{}} busyId={null} onContinue={noop} />
  </HomeSeen>);
};

describe("in Indonesian no English is left on the Managers page", () => {
  const state = { limitTodayUsd: 0.5, spentTodayUsd: 2, at: "2026-11-28T10:00:00.000Z" } as never;

  test("the View button of the Live sessions table and its menu", () => {
    setCurrentLang("id");
    const html = renderToStaticMarkup(<ColumnMenu columns={[]} onToggle={noop} density="compact" onDensity={noop} />);
    for (const word of ["View", "Columns", "Density", "Compact", "Comfortable"]) expect(html).not.toContain(word);
  });

  test("the budget words", () => {
    setCurrentLang("id");
    expect(spentText(state)).toContain(" dari ");
    expect(overrideLabel()).not.toContain("today");
    expect(todayText(state)).toStartWith("Hari ini ");
    expect(levelNote("paused")).toBe("Dijeda oleh anggaran");
  });

  test("the main agent, the tab title, the forget text and the clock", () => {
    setCurrentLang("id");
    expect(managerFace("coder", null).line).toBe("Agen utama");
    expect(titleFor({ mode: "needs", count: 3 }, "cm")).toBe("! 3 menunggu Anda · cm");
    expect(titleFor({ mode: "working", count: 2 }, "cm")).toBe("(2) bekerja · cm");
    expect(confirmWords().forgetBody).toContain("di Sessions,");
    const at = new Date(2026, 10, 28, 22, 5).toISOString();
    expect(managerStatus({ status: "suspended", exit: { reason: "owner", at }, lastEventAt: at, createdAt: at } as never, Date.parse(at)).reason).toContain("sejak 22:05");
  });
});

describe("one wording for a manager that stopped on an error", () => {
  const at = "2026-11-28T10:05:00.000Z";
  const suspended = (reason: string) => managerStatus({ status: "suspended", exit: { reason, at }, lastEventAt: at, createdAt: at } as never, Date.parse(at));
  const warn = { code: "session-missing", severity: "warn", message: "", primaryAction: { label: "", verb: "recover", args: {} } } as never;

  test("says the same as an exited one, in the danger tone, never just Stopped", () => {
    setCurrentLang("id");
    expect(suspended("missing-transcript")).toMatchObject({ label: "Berhenti karena error", tone: "danger" });
    expect(suspended("crash-loop")).toMatchObject({ label: "Error berulang", tone: "danger" });
    expect(suspended("owner")).toMatchObject({ label: "Dihentikan", tone: "neutral" });
  });

  test("keeps the health sentence, and says why without one", () => {
    const s = suspended("missing-transcript");
    expect(reasonOf(s, warn)!.text).toBe(sayWarning(warn).text);
    expect(reasonOf(s)!.text).toContain("Transcript missing");
  });
});

describe("today's cost never reads $0 by mistake", () => {
  const view = (spentToday?: number) => renderToStaticMarkup(<ManagersView
    live={{ data: { managers: [], others: [] } as never, error: undefined, loading: false, connected: true, summaries: {}, health: {}, reload: noop }}
    canWrite={false} readOnly hostBusy={false} busyId={null} otherFail={null}
    onStartHost={noop} onNew={noop} onContinue={noop} spentToday={spentToday} />);

  test("shows the database total, also with no manager running", () => {
    expect(view(3.5)).toContain("est. $3.50");
  });

  test("says it is loading while the number is not known", () => {
    setCurrentLang("id");
    const html = view();
    expect(html).toContain("Memuat…");
    expect(html).not.toContain("$0");
  });
});

describe("live sessions table leaves room for the session title", () => {
  const s = { id: "abc", title: "Fix checkout", project_cwd: "/Users/dev/code/shop", model: "claude-opus-4-5", context_used: 10, context_window: 100, cost_usd: 1, last_ts: "2026-11-28T10:05:00.000Z" } as never;
  const cell = (id: string, hidden?: string[]) => renderToStaticMarkup(<>{liveColumns(Date.parse("2026-11-28T10:06:00Z"), hidden).find((c) => c.id === id)!.cell(s)}</>);

  test("below 2xl the model moves under the title; last active keeps its sortable column from sm up", () => {
    const cols = liveColumns(0);
    expect(cols.filter((c) => c.id === "model" || c.id === "last").map((c) => c.hideBelow)).toEqual(["2xl", "sm"]);
    expect(cell("session").split("<time")).toHaveLength(2); // the phone line only, not a second time under the title
    expect(cell("session")).toContain("2xl:hidden");
    expect(cell("session")).toContain('title="claude-opus-4-5"');
  });

  test("a column hidden in the View menu does not come back under the title", () => {
    expect(cell("session", ["model"])).not.toContain('title="claude-opus-4-5"');
  });

  test("the context bar sits above its numbers", () => {
    expect(cell("context")).toContain("flex-col");
  });
});

test("a row not checked yet does not wear the picture of Needs you, which is on the same page", () => {
  const html = list(true);
  expect(html).toContain("circle-dashed");
  expect(html).not.toContain("circle-question-mark");
});

describe("saved managers table at 1280 px", () => {
  test("the action sits under the state, wraps, and has no dot of its own", () => {
    const html = renderToStaticMarkup(<ReasonLine r={{ text: "Transcript missing", tone: "danger", action: { label: "Restore from vault" } as never }} canWrite busy={false} onAction={noop} />);
    expect(html).not.toContain("·");
    expect(html).toContain("flex-col");
    expect(html).toMatch(/<button[^>]*class="[^"]*whitespace-normal/);
  });

  test("a long path wraps in at most three lines, whole in the title, and the button stays outside the cut", () => {
    const text = `Claude Code not readable at /opt/${"a".repeat(200)}`;
    const html = renderToStaticMarkup(<ReasonLine r={{ text, tone: "warning", action: { label: "Re-check" } as never }} canWrite busy={false} onAction={noop} clamp />);
    expect(html).toMatch(new RegExp(`<span title="${text}" class="[^"]*\\[overflow-wrap:anywhere\\][^"]*line-clamp-3`));
    expect(html).toMatch(/<\/span><button[^>]*>Re-check</);
  });

  test("below xl the source sits under the name instead of in its own column", () => {
    const table = list().split("</table>")[0]!;
    // Not `max-xl:hidden`: Chrome matches it and `xl:` both at exactly 1280 px, which hid the source in both places.
    expect(table).toMatch(/<th [^>]*class="[^"]*hidden px-1.5 xl:table-cell[^"]*"[^>]*>Source/);
    expect(table).toMatch(/<div class="[^"]*xl:hidden/);
  });
});

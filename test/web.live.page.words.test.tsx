import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { LiveSession } from "../src/server/dashboard.types.ts";
import { liveColumns } from "../src/web/components/live.columns.tsx";
import { ContinueCell, type Outside } from "../src/web/components/live.outside.tsx";
import { OtherSessions, type OtherRow } from "../src/web/components/managers.others.tsx";
import { SessionCell } from "../src/web/components/session.cell.tsx";
import { SessionStatusBadge } from "../src/web/components/status.badge.tsx";
import { OverviewTable, WorkOverviewPage } from "../src/web/components/work.overview.page.tsx";
import { mergeOverview, type OverviewRow } from "../src/web/lib/work.overview.ts";
import { levelLabel } from "../src/web/lib/live.table.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { LivePage } from "../src/web/pages/live.page.tsx";
import { shownStrings } from "./shown.strings.ts";

afterEach(() => {
  setCurrentLang("en");
  closeManagersSocket(); // a static render of Live opens it and runs no effect that would close it
});

const NOW = Date.parse("2026-12-25T12:00:00Z");
const session = (min: number, used: number): LiveSession => ({
  id: `abcdef12-${min}`, title: null, project_cwd: "/Users/dev/code/shop", model: "claude-opus-4-7", context_used: used, context_window: 200_000, cost_usd: 1,
  last_ts: new Date(NOW - min * 60_000).toISOString(),
} as unknown as LiveSession);
/** One row per state: live and calm, idle and warning, ended and critical. */
const ROWS = [session(0, 20_000), session(8, 160_000), session(60, 190_000)];

const outside = { byId: new Map([[ROWS[0]!.id, { sessionId: ROWS[0]!.id, continueOptions: ["resume"] }]]), cont: { busyId: ROWS[0]!.id }, canWrite: true, rows: [] } as unknown as Outside;

/** Everything the tab draws for the three rows: the page shell, headers, cells and the cells' phone lines. */
const draw = () => [
  renderToStaticMarkup(<LivePage range="7d" dataVersion={0}params={new URLSearchParams()} />),
  ...liveColumns(NOW).map((c) => renderToStaticMarkup(<>{c.header}{ROWS.map((s) => <div key={s.id}>{c.cell(s)}</div>)}</>)),
  ...ROWS.map((s) => renderToStaticMarkup(<><SessionCell id={s.id} title={s.title} projectCwd={s.project_cwd} lastTs={s.last_ts} now={NOW} /><SessionStatusBadge lastTs={s.last_ts} now={NOW} iconOnly /></>)),
  renderToStaticMarkup(<ContinueCell id={ROWS[0]!.id} outside={outside} />),
  levelLabel("ok"),
].join("\n");

const ENGLISH = ["Live sessions", "Claude sessions", "Untitled chat","Context used", "Used", "Last active", "Session", "Context", "Cost", ">Live<", ">Idle<", ">Ended<", ">live<", ">idle<", ">ended<", "% used", "Working…", "Under "];

const board = (stalled: boolean) => ({ line: "", step: "T-1", done: 1, total: 2, stalled, debt: 1, card: null });
const overviewRow = (id: string, stalled: boolean) => ({ id, name: id, agent: "manager", cwd: "/a", board: board(stalled) }) as unknown as Parameters<typeof mergeOverview>[0][number];
const OVERVIEW: OverviewRow[] = mergeOverview([overviewRow("a", false), overviewRow("b", true)], [{ name: "lab", alias: "Lab", label: null, port: null, tunnelOn: false, managers: undefined }]);
const drawWork = () => renderToStaticMarkup(<><WorkOverviewPage /><OverviewTable rows={OVERVIEW} /></>);

describe("Work overview tab", () => {
  test("in Indonesian no English label is left", () => {
    setCurrentLang("id");
    const html = drawWork();
    // "Work overview" is the tab's name, English in both languages.
    for (const word of ["What each", "Loading", "Machine", "This machine", ">Step<", ">Done<", "talled", "Debt", ">Card<"]) expect(html).not.toContain(word);
    for (const word of ["Work overview","Memuat…", "Mesin ini", "Langkah", ">macet<", "Sisa kerja", "Kartu"]) expect(html).toContain(word);
  });

  test("in English the labels are unchanged", () => {
    const html = drawWork();
    for (const word of ["Work overview", "Loading…", "Machine", "This machine", ">Step<", ">Done<", ">Stalled<", ">stalled<", ">Debt<", ">Card<"]) expect(html).toContain(word);
  });

  test("no word on the tab stands outside a word table", async () => {
    const source = await Bun.file(new URL("../src/web/components/work.overview.page.tsx", import.meta.url)).text();
    expect(shownStrings(source, true).filter((s) => !/(^| )(flex|block|w-|sm:)/.test(s))).toEqual([]);
  });
});

describe("Live sessions tab", () => {
  test("the card for sessions outside the dashboard names an untitled one like the table", () => {
    setCurrentLang("id");
    const other = { sessionId: "99999999-aaaa", title: null, cwd: "/a/b", lastTs: new Date(NOW).toISOString(), continueOptions: ["resume"] } as unknown as OtherRow;
    const html = renderToStaticMarkup(<OtherSessions others={[other]} canWrite={false} busyId={null} fail={null} onContinue={() => {}} />);
    expect(html).toContain("Chat tanpa judul, ");
    expect(html).not.toContain("99999999<");
    expect(html).not.toContain("Untitled chat");
  });

  test("in Indonesian no English label is left", () => {
    setCurrentLang("id");
    const html = draw();
    // "Live sessions" is the page's name, English in both languages.
    for (const word of ENGLISH.filter((w) => w !== "Live sessions")) expect(html).not.toContain(word);
    for (const word of ["Live sessions", "Chat tanpa judul","Konteks terpakai", "Terakhir aktif", "Langsung", "Diam", "Selesai", "% terpakai", "Memproses…", "Di bawah 70%"]) expect(html).toContain(word);
  });

  test("in English the labels are unchanged", () => {
    const html = draw();
    for (const word of ["Live sessions", "Untitled chat","Context used", "Used", "Last active", "Session", "Cost (est.)", ">Live<", ">Idle<", ">Ended<", "% used", "Working…", "Under 70%"]) expect(html).toContain(word);
  });

  test("no word on the tab stands outside a word table", async () => {
    for (const file of ["pages/live.page", "components/live.columns", "components/live.outside", "components/session.cell", "components/status.badge", "components/context.bar"]) {
      const source = await Bun.file(new URL(`../src/web/${file}.tsx`, import.meta.url)).text();
      // Class lists are the only other strings with spaces in these files.
      expect(shownStrings(source, true).filter((s) => !/(^| )(flex|block|w-|sm:)/.test(s))).toEqual([]);
    }
  });
});

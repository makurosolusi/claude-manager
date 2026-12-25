import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { HealthItem } from "../src/server/managers.types.ts";
import { ManagerPeek } from "../src/web/components/managers.peek.tsx";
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

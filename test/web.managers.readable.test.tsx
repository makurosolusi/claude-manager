import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ReasonLine } from "../src/web/components/managers.cells.tsx";
import { ManagerList } from "../src/web/components/managers.list.tsx";
import type { RowCtl } from "../src/web/lib/managers.row.use.ts";
import { unifiedRows } from "../src/web/lib/managers.unified.ts";

afterEach(() => setCurrentLang("en"));
const noop = () => {};

const rec = { id: "shop", cwd: "/Users/dev/code/shop", projectKey: "shop", brainKey: "shop", agent: "manager", mode: "chat", pinned: false, status: "exited", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00.000Z", lastEventAt: "2026-11-28T10:05:00.000Z", pid: null, restarts: [], exit: { reason: "missing-transcript", at: "2026-11-28T10:05:00.000Z" } } as unknown as ManagerRecord;
const list = () => {
  const [row] = unifiedRows({ managers: [rec], others: [], now: Date.parse("2026-11-28T10:06:00Z"), home: "/Users/dev" }).saved;
  return renderToStaticMarkup(<ManagerList rows={[row!]} caption="Saved" canWrite ctl={{ busyId: null, pending: {}, health: noop } as unknown as RowCtl} ask={noop as never} health={{}} selfWork={{}} busyId={null} onContinue={noop} />);
};

describe("saved managers table at 1280 px", () => {
  test("the action sits under the state, wraps, and has no dot of its own", () => {
    const html = renderToStaticMarkup(<ReasonLine r={{ text: "Transcript missing", tone: "danger", action: { label: "Restore from vault" } as never }} canWrite busy={false} onAction={noop} />);
    expect(html).not.toContain("·");
    expect(html).toContain("flex-col");
    expect(html).toMatch(/<button[^>]*class="[^"]*whitespace-normal/);
  });

  test("below xl the source sits under the name instead of in its own column", () => {
    const table = list().split("</table>")[0]!;
    expect(table).toMatch(/<th [^>]*class="[^"]*max-xl:hidden[^"]*"[^>]*>Source/);
    expect(table).toMatch(/<div class="[^"]*xl:hidden/);
  });
});

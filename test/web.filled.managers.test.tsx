// T-1774: after a reload the Team > Managers page must be drawn from the list the tab kept, not from empty skeletons.
import { afterAll, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ManagersPage } from "../src/web/pages/managers.page.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { fill } from "../src/web/lib/first.draw.ts";

const row = { id: "m1", cwd: "/p", label: "Shop keeper", callName: "gull", agent: "manager", mode: "chat", status: "suspended", pid: null, createdAt: "2026-12-26T10:00:00.000Z", restarts: [], transcriptPath: null };

afterAll(() => {
  fill([]);
  resetStore();
});

test("the Managers page draws the kept list on its first draw, without a waiting sign", () => {
  fill([{ url: "/api/managers", path: "/api/managers", data: { managers: [row], others: [], max: 5 }, okAt: Date.now() }]);
  const html = renderToStaticMarkup(<ManagersPage since="" range="30d" dataVersion={0} params={new URLSearchParams()} tiers={undefined as never} roles={undefined as never} />);
  expect(html).not.toContain("Loading managers");
});

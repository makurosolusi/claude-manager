import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CENTRAL_SUBTITLE, CENTRAL_TITLE, CentralRow, centralRowView } from "../src/web/components/workspace.central.row.tsx";
import { CENTRAL_API, centralHref, centralOf, ensureCentral } from "../src/web/lib/central.ts";
import { SELECTED } from "../src/web/lib/selected.style.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";

const rec = (id: string, over: Partial<ManagerRecord> = {}) => ({ id, cwd: `/p/${id}`, projectKey: id, status: "idle", ...over }) as ManagerRecord;
const CENTRAL = rec("c1", { central: true, agent: "central" });
const LIST = [rec("m1"), CENTRAL, rec("m2")];

test("centralOf finds the flagged record, or none", () => {
  expect(centralOf(LIST)?.id).toBe("c1");
  expect(centralOf([rec("m1")])).toBeUndefined();
});

test("the view is selected only while Central's chat is open", () => {
  expect(centralRowView(LIST, "c1")).toMatchObject({ selected: true, hint: "Open Central" });
  expect(centralRowView(LIST, "m1").selected).toBe(false);
  expect(centralRowView([rec("m1")], undefined)).toMatchObject({ central: undefined, selected: false, hint: "Open Central (starts it)" });
});

test("the row is a labelled button with the title, subtitle and tint when selected", () => {
  const html = renderToStaticMarkup(<CentralRow managers={LIST} chatId="c1" onNavigate={() => {}} editable />);
  expect(html).toContain("<button");
  expect(html).toContain(`>${CENTRAL_TITLE}<`);
  expect(html).toContain(CENTRAL_SUBTITLE);
  expect(html).toContain('aria-current="page"');
  expect(html).toContain(SELECTED);
  const idle = renderToStaticMarkup(<CentralRow managers={[rec("m1")]} chatId="m1" onNavigate={() => {}} editable />);
  expect(idle).toContain('aria-label="Open Central (starts it)"');
  expect(idle).not.toContain("aria-current");
  expect(idle).not.toContain(SELECTED);
});

test("Central's link is its own page, with the chat when known", () => {
  expect(centralHref("c1")).toBe("#/central?chat=c1");
  expect(centralHref()).toBe("#/central");
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test("ensureCentral posts to /api/central and answers the record", async () => {
  const calls: { url: string; method?: string }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method });
    return Response.json(CENTRAL);
  }) as typeof fetch;
  expect((await ensureCentral()).id).toBe("c1");
  expect(calls.filter((c) => c.url === CENTRAL_API)).toEqual([{ url: CENTRAL_API, method: "POST" }]);
});

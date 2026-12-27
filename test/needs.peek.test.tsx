// T-1053 (#395): the bell said 4 while its menu said "No chat waits for you.". What the menu names is what the number counts.
import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem,NeedKind, NeedsView } from "../src/needs/needs.types.ts";
import { backAt } from "../src/web/components/needs.act.tsx";
import { NeedsBadge } from "../src/web/components/needs.badge.tsx";
import { NEEDS_PAGE, NeedsPeek } from "../src/web/components/needs.peek.tsx";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

let stop = () => {};
afterEach(() => { stop(); closeManagersSocket(); setCurrentLang("en"); });
/** The page's store holding `items`. */
async function shows(items: NeedItem[]) {
  const socket = { you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket;
  const view: NeedsView = { at: Date.now(), count: items.length, items, later: 0, partial: [], closed: [] };
  stop = subscribeNeeds(socket, () => {}, {
    fetch: async () => view, readOnly: () => false,
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} },
  });
  await new Promise((r) => setImmediate(r));
}
const item = (kind: NeedKind, id: string, title: string, o: Partial<NeedItem> = {}): NeedItem => ({ key: `${kind}:${id}`, keys: [`${kind}:${id}`], kind, at: Date.now() - 60_000, managerId: null, taskId: null, title, tone: "warning", canSnooze: false, ...o });
const rows = (html: string) => [...html.matchAll(/<a role="menuitem" href="([^"]*)".*?<\/a>/g)].map((m) => ({ href: m[1]!, html: m[0] }));

describe("the bell's menu", () => {
  test("no chat asks, four other things do: all four are named and lead somewhere, under the same number", async () => {
    const four = [item("job", "a:r1", "Job failed: news"), item("friend", "f1", "Rusa wants to connect"), item("question", "task", "Check the export", { taskId: 7, review: true }), item("crash", "m1:5", "Stopped by an error", { managerId: "m1", tone: "danger" })];
    await shows(four);
    const html = renderToStaticMarkup(<NeedsPeek />);
    const got = rows(html);
    expect(got).toHaveLength(4);
    four.forEach((f, i) => expect(got[i]!.html).toContain(f.title));
    expect(got.map((r) => r.href.split("?")[0])).toEqual(["#/jobs/a", "#/inbox", expect.stringContaining("#/"), "#/workspace"]);
    expect(renderToStaticMarkup(<NeedsBadge />)).toContain('aria-label="4 waiting for you"');
  });

  test("each row shows what it is, in the tone and with the spoken label the dot had", async () => {
    await shows([
      item("approval", "a", "Bash wants your approval", { say: { code: "tool-waits", facts: { tool: "Bash" } } }), item("approval", "p", "A plan waits for your yes", { say: { code: "plan-waits", facts: {} } }),
      item("question", "q", "Which one?"), item("browser", "b:1", "Shop needs you"),
    ]);
    const got = rows(renderToStaticMarkup(<NeedsPeek />));
    ["shield-check", "clipboard-check", "circle-question-mark", "key-round"].forEach((icon, i) => expect(got[i]!.html).toContain(`lucide-${icon}`));
    for (const r of got) { expect(r.html).toContain('<span class="sr-only">Needs you</span>');expect(r.html).toContain("text-tone-warning-fg"); }
  });

  test("a problem", async () => {
    await shows([item("crash", "m1:5", "Stopped by an error", { tone: "danger" })]);
    const html = renderToStaticMarkup(<NeedsPeek />);
    expect(html).toContain("lucide-triangle-alert");
    expect(html).toContain('<span class="sr-only">Problem</span>');
  });

  test("on an Indonesian page the host's own words are Indonesian, somebody else's stay", async () => {
    await shows([item("job", "a:r1", "Job failed: news", { say: { code: "job-failed", facts: { job: "news" } } }), item("question", "task", "Check the export", { taskId: 7 }), item("friend", "f1", "Rusa asks for work")]);
    setCurrentLang("id");
    const html = renderToStaticMarkup(<NeedsPeek />);
    expect(html).not.toContain("Job failed");
    for (const text of ["Pekerjaan terjadwal gagal: news", "Check the export", "Rusa asks for work" /* an older host sends no code */]) expect(html).toContain(text);
    expect(renderToStaticMarkup(<NeedsBadge />)).toContain('aria-label="3 menunggu Anda"');
  });

  test("more than fit: the first page", async () => {
    await shows(Array.from({ length: NEEDS_PAGE + 3 }, (_, i) => item("job", `j${i}:r`, `Job ${i} failed`)));
    expect(rows(renderToStaticMarkup(<NeedsPeek />))).toHaveLength(NEEDS_PAGE);
  });

  test("nothing waits: nothing here", async () => {
    await shows([]);
    expect(renderToStaticMarkup(<NeedsPeek />)).toBe("");
  });
});

test("when something put off is back: today, tomorrow, else the weekday", () => {
  const now = new Date(2026, 11, 23, 15, 0).getTime(); // test-only: a Wednesday
  expect(backAt(new Date(2026, 11, 23, 19, 0).getTime(), now)).toBe("today at 19:00");
  expect(backAt(new Date(2026, 11, 24, 9, 0).getTime(), now)).toBe("tomorrow at 09:00");
  expect(backAt(new Date(2026, 11, 26, 9, 0).getTime(), now)).toBe("Sat at 09:00");
});

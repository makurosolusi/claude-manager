import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NotebookPen } from "lucide-react";
import { FloatPanel } from "../src/web/components/workspace.float.shell.tsx";
import { AuthStatus } from "../src/web/components/workspace.rail.auth.tsx";
import { LatestChats } from "../src/web/components/workspace.rail.latest.tsx";

const noop = () => {};

describe("float panel heading", () => {
  // The panel places itself by the window's size.
  const g = globalThis as { innerWidth?: number; innerHeight?: number };
  const had = [g.innerWidth, g.innerHeight];
  beforeAll(() => { g.innerWidth = 1280; g.innerHeight = 800; });
  afterAll(() => { [g.innerWidth, g.innerHeight] = had; });
  const panel = (icon?: typeof NotebookPen) =>
    renderToStaticMarkup(<FloatPanel id="p" icon={icon} label="Notes" fullHref="#/notes" close={noop}>body</FloatPanel>);

  test("shows the icon of what opened it, before the title", () => {
    const h2 = panel(NotebookPen).match(/<h2.*?<\/h2>/)![0];
    expect(h2).toContain("lucide-notebook-pen");
    expect(h2.indexOf("lucide-notebook-pen")).toBeLessThan(h2.indexOf("Notes"));
    expect(h2).toContain('<span class="min-w-0 truncate">Notes</span>');
  });

  test("without an icon the heading is as before", () => {
    expect(panel()).toContain('<h2 class="min-w-0 flex-1 px-1 text-sm font-medium truncate">Notes</h2>');
  });
});

describe("sign-in line", () => {
  const line = (auth: unknown) => renderToStaticMarkup(createElement(AuthStatus, { auth: auth as never }));

  test("a key in the colour of the state", () => {
    const html = line({ view: { state: "signed-out", login: { state: "idle" } }, err: null });
    expect(html).toContain("lucide-key-round");
    expect(html).toContain("text-tone-warning-fg");
  });

  test("moves while the status is read or a sign-in runs", () => {
    expect(line({ view: null, err: null })).toContain('data-act="look"');
    const signing = line({ view: { state: "signed-out", login: { state: "waiting" } }, err: null });
    expect(signing).toContain('data-act="web"');
    expect(signing).not.toContain("lucide-key-round");
  });
});

test("the Latest block has its icon", () => {
  const html = renderToStaticMarkup(<LatestChats chats={[{ root: { id: "r", name: "proj" } as never, m: { id: "m", cwd: "/r", status: "idle", createdAt: "2026-01-01T00:00:00Z" } as never }]} titleOf={() => "A chat"} hrefOf={() => "#/x"} onNavigate={noop} />);
  expect(html).toContain("lucide-history");
});

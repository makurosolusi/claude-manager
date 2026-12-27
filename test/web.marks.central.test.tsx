import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CentralHandoffs } from "../src/web/components/central.handoffs.tsx";
import { CentralProjects } from "../src/web/components/central.projects.tsx";
import { LinkingRow } from "../src/web/components/peers.contact.card.tsx";
import { PeerProjects } from "../src/web/components/peers.projects.tsx";
import type { CentralHandoff, CentralProject } from "../src/host/host.types.ts";

const LONG = "a-very-long-project-name-that-has-to-be-cut-somewhere-on-a-phone";

test("a Central project row: the project's picture stays, the long name is cut, the state has its mark", () => {
  const project = { project: LONG, cwd: "/p/x", openTasks: 2, manager: null } as CentralProject;
  const html = renderToStaticMarkup(<CentralProjects projects={[project]} more={0} rows={[]} needs={[]} now={Date.now()} onNavigate={() => {}} />);
  expect(html).toContain(`title="${LONG}"`);
  expect(html).toContain("lucide-folder-git");
  expect(html).toContain(`<span class="min-w-0 truncate">${LONG}</span>`);
  expect(html).toContain("lucide-circle-stop");
});

test("handed-out work: the project is pictured and the state has a resting mark", () => {
  const handoff = { id: "h1", at: Date.now(), project: "web", managerId: "m1", text: "do it", delivered: true, tasks: [], report: null } as unknown as CentralHandoff;
  const html = renderToStaticMarkup(<CentralHandoffs handoffs={[handoff]} onNavigate={() => {}} />);
  expect(html).toContain("lucide-folder-git");
  expect(html).toContain('data-still="true"');
});

test("handed-out work in progress with nobody busy has the task's still picture", () => {
  const handoff = { id: "h2", at: Date.now(), project: "web", managerId: "m1", text: "do it", delivered: true, tasks: [{ status: "in_progress" }], report: null } as unknown as CentralHandoff;
  const html = renderToStaticMarkup(<CentralHandoffs handoffs={[handoff]} onNavigate={() => {}} />);
  expect(html).toContain("lucide-activity");
  expect(html).not.toContain("data-act=");
});

test("a contact's linking row has its computer before the name", () => {
  const html = renderToStaticMarkup(<LinkingRow linking={{ node: "studio" } as Parameters<typeof LinkingRow>[0]["linking"]} />);
  expect(html).toContain("lucide-laptop");
  expect(html).toContain(">studio</span>");
});

test("a contact's managers: a readable state with its mark, never the raw word", () => {
  const m = (handle: string, status: string) => ({ handle, address: handle, label: handle, name: handle, status, task: null });
  const html = renderToStaticMarkup(<PeerProjects projects={[{ project: "web", managers: [m("a", "needs_you"), m("b", "waiting"), m("c", "odd")] }]} />);
  expect(html).toContain("lucide-folder-git");
  expect(html).toContain("Needs you");
  expect(html).not.toContain("needs_you");
  expect(html).toContain('data-act="you"');
  expect(html).toContain('data-act="idle"');
  expect(html).toContain("odd");
});

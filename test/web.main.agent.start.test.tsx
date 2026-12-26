import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProjectRow } from "../src/server/dashboard.types.ts";
import { MainAgentStart, pickStart } from "../src/web/components/main.agent.start.tsx";

const row = (project: string, last_ts: string, kind: ProjectRow["kind"] = "project") => ({ project, name: project.split("/").at(-1)!, last_ts, kind }) as ProjectRow;
const rows = [row("~/old", "2026-01-01T00:00:00Z"), row("~/app", "2026-02-01T00:00:00Z"), row("/tmp/x", "2026-03-01T00:00:00Z", "temp")];

test("offers the project worked in last, never a temporary one", () => {
  expect(pickStart(rows, [{ projects: [] }])).toEqual({ target: rows[1]!, covered: [] });
});

test("offers nothing when that project or a folder above it already has a default, so Undo only removes what was added", () => {
  expect(pickStart(rows, [{ projects: ["~/app"] }]).target).toBeNull();
  expect(pickStart(rows, [{ projects: ["~"] }]).target).toBeNull();
  expect(pickStart(rows, [{ projects: ["~/ap"] }]).target).toBe(rows[1]!);
});

test("says what happens without a command; read-only offers no button and no link", () => {
  const readOnly = renderToStaticMarkup(<MainAgentStart write={false} />);
  expect(readOnly).toContain("No main agent");
  for (const s of ["claude-manager", "<button", "<a "]) expect(readOnly).not.toContain(s);
  expect(renderToStaticMarkup(<MainAgentStart write />)).toContain("#/divisions/default?tab=projects");
});

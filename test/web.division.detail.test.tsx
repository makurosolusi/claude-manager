import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionsResponse, DivisionView } from "../src/server/divisions.types.ts";
import { DivisionLook } from "../src/web/components/division.look.tsx";
import { DivisionSettings } from "../src/web/components/division.settings.tsx";
import { DivisionTeam } from "../src/web/components/division.team.tsx";
import { divisionFailure } from "../src/web/lib/divisions.client.ts";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { activeNav, crumbs } from "../src/web/lib/shell.routes.ts";

const base: DivisionView = {
  id: "frontend", name: "Frontend", purpose: "Screens", manager: "manager", agent: "frontend-manager", implicit: false,
  roster: ["coder", "tester"], rules: "", scope: "", labels: {}, template: "frontend", icon: null, color: null, scope_missing: false, warning: null, projects: [],
};
const data: DivisionsResponse = {
  items: [base], templates: [], limits: { warn: 15, max: 30 }, etag: "e",
  pool: [{ name: "coder", kind: "preset", disabled: false, description: "" }, { name: "tester", kind: "preset", disabled: true, description: "" }],
};
const noWrite = async () => true;
const team = (d: DivisionView, editable: boolean) => renderToStaticMarkup(<DivisionTeam division={d} data={data} editable={editable} busy={false} onWrite={noWrite} />);

describe("division detail", () => {
  test("route: crumbs lead back to Divisions and the nav item stays active", () => {
    expect(crumbs("/divisions/frontend")).toEqual([{ label: "Divisions", path: "/divisions" }, { label: "frontend" }]);
    expect(activeNav("/divisions/frontend")).toBe("/divisions");
  });

  test("team rows: job line, Turned off badge and a labelled Remove when editable", () => {
    const html = team(base, true);
    expect(html).toContain("Team · 2");
    expect(html).toContain("Ships the smallest change that works, with tests.");
    expect(html).toContain("Turned off");
    expect(html).toContain('aria-label="Remove coder from Frontend"');
    expect(html).toContain("Add agents");
  });

  test("Default is read-only: rows and the note, no Remove or Add agents", () => {
    const html = team({ ...base, id: "default", name: "Default", implicit: true }, false);
    expect(html).toContain("Default always includes every enabled agent. Turn agents on or off on the Agents page.");
    expect(html).not.toContain("Remove");
    expect(html).not.toContain("Add agents");
  });

  test("DivisionLook: named icon and colour radios in labelled radio groups", () => {
    const html = renderToStaticMarkup(<DivisionLook name="Frontend" icon="palette" color="blue" onChange={() => {}} />);
    expect(html.match(/role="radiogroup"/g)).toHaveLength(2);
    expect(html.match(/type="radio"/g)).toHaveLength(14);
    for (const label of ["Layers", "Design", "Server", "Docs", "Release", "Security", "Research", "Code", "Slate", "Blue", "Green", "Amber", "Red", "Purple"]) expect(html).toContain(`${label}</label>`);
    expect(html).toContain(`checked="" value="palette"`);
    expect(html).toContain(`checked="" value="blue"`);
  });

  test("Approved scope shows only for a security division", () => {
    const settings = (d: DivisionView) => renderToStaticMarkup(<DivisionSettings division={d} busy={false} onWrite={noWrite} />);
    expect(settings(base)).not.toContain("Approved scope");
    const sec = settings({ ...base, template: "security" });
    expect(sec).toContain("Approved scope");
    expect(sec).toContain("Red-team agents get no work");
    expect(sec).toContain("Save changes");
  });

  test("a 412 says Divisions changed elsewhere, never 'This agent changed'", () => {
    const text = divisionFailure(new ApiWriteError("POST", "/api/divisions", 412, "stale")).text;
    expect(text).toBe("Could not save. Divisions changed in another tab or the CLI. Reloaded the latest version; try again.");
    expect(divisionFailure(new ApiWriteError("POST", "/api/divisions", 400, "bad name")).text).toBe("bad name");
  });
});

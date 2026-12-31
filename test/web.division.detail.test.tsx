import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DivisionsResponse, DivisionView } from "../src/server/divisions.types.ts";
import { DeleteForm } from "../src/web/components/division.delete.tsx";
import { DivisionHeader } from "../src/web/components/division.header.tsx";
import { DivisionLook } from "../src/web/components/division.look.tsx";
import { overviewStats, quietSince } from "../src/web/components/division.overview.tsx";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { DivisionProjects, projectsNote } from "../src/web/components/division.projects.tsx";
import { DivisionSettings } from "../src/web/components/division.settings.tsx";
import { DivisionTeam } from "../src/web/components/division.team.tsx";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import { addProject, divisionFailure, removeProject, type DivisionWrite } from "../src/web/lib/divisions.client.ts";
import { deleteArmed, tabOf, type DivisionTab } from "../src/web/lib/divisions.list.ts";
import { nameError } from "../src/web/lib/divisions.text.ts";
import { draftDirty, draftOf } from "../src/web/lib/divisions.view.ts";
import { hashHref } from "../src/web/lib/hash.route.ts";
import { activeNav, crumbs } from "../src/web/lib/shell.routes.ts";

// test-only fixtures
const base: DivisionView = {
  id: "frontend", name: "Frontend", purpose: "Screens", manager: "manager", agent: "frontend-manager", implicit: false,
  roster: ["coder", "tester"], rules: "", scope: "", labels: {}, template: "frontend", icon: null, color: null, scope_missing: false, warning: null, projects: [], pack: null,
};
const data: DivisionsResponse = {
  items: [base], templates: [], limits: { warn: 15, max: 30 }, etag: "e",
  pool: [{ name: "coder", kind: "preset", disabled: false, description: "", tier: "work", model: null }, { name: "tester", kind: "preset", disabled: true, description: "", tier: "basic", model: null }],
};
const noWrite = async () => true;
const team = (d: DivisionView, editable: boolean) => renderToStaticMarkup(<DivisionTeam division={d} data={data} editable={editable} busy={false} onWrite={noWrite} />);
const tabHref = (t: DivisionTab) => hashHref("/divisions/frontend", { tab: t === "overview" ? undefined : t });
const header = (d: DivisionView, tab: DivisionTab, write: boolean | null = true) => renderToStaticMarkup(
  <DivisionHeader division={d} running={1} tab={tab} tabHref={tabHref} write={write} busy={false} onDuplicate={() => {}} onDelete={() => {}} />,
);

/** A fake `DivisionWrite` that runs the work against a stubbed fetch and keeps each success notice. */
function recordingWrite() {
  const bodies: { url: string; method: string; body: unknown }[] = [];
  const notices: ReturnType<Parameters<DivisionWrite>[1]>[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method) bodies.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json({ token: "t", items: [], etag: "e2" });
  }) as unknown as typeof fetch;
  const onWrite: DivisionWrite = async (work, ok) => { const r = await work("e1"); notices.push(ok(r)); return true; };
  return { onWrite, bodies, notices };
}
const realFetch = globalThis.fetch;
// sendJson caches the stub's `/api/session`-less reply as the session (no `write` = read-only); drop it so later files in the same process start clean.
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

describe("division detail: overview facts", () => {
  const limits = { warn: 15, max: 30 };
  const stats = (division: DivisionView, managers: ManagerRow[] | null, working: string[] = []) =>
    overviewStats({ division, limits, managers, working, tabHref: (t) => t }).map((s) => `${s.label}=${s.value}`);
  const manager = (at: string, status = "exited") => ({ agent: "frontend-manager", status, lastEventAt: at, createdAt: at }) as unknown as ManagerRow;

  test("zeros are left out; a division with no work has no tiles", () => {
    expect(stats(base, [])).toEqual([]);
    expect(stats({ ...base, projects: ["/p"] }, [manager("2026-01-01T00:00:00Z", "working")], ["coder"]))
      .toEqual(["Working now=1", "Managers running=1", "Projects using it=1"]);
  });
  test("the team size is a tile only near its limit; an unreadable managers list still says so", () => {
    expect(stats({ ...base, roster: Array.from({ length: 16 }, (_, i) => `a${i}`) }, [])).toEqual(["Agents=16"]);
    expect(stats(base, null)).toEqual(["Managers running=—"]);
  });
  test("quiet means no manager event in the last 30 days", () => {
    const now = Date.parse("2026-12-31T00:00:00Z");
    expect(quietSince([], now)).toBe(true);
    expect(quietSince([manager("2026-11-01T00:00:00Z")], now)).toBe(true);
    expect(quietSince([manager("2026-11-01T00:00:00Z"), manager("2026-12-20T00:00:00Z")], now)).toBe(false);
  });
});

describe("division detail: route and tabs", () => {
  test("crumbs lead back to Divisions and the nav item stays active", () => {
    expect(crumbs("/divisions/frontend")).toEqual([{ label: "Divisions", path: "/divisions" }, { label: "frontend" }]);
    expect(activeNav("/divisions/frontend")).toBe(activeNav("/divisions"));
    expect(activeNav("/divisions/frontend")).toBe("/managers"); // the Team item
  });
  test("?tab= picks the tab: Overview by default and for junk, never Settings on Default", () => {
    expect(tabOf(new URLSearchParams(""), false)).toBe("overview");
    expect(tabOf(new URLSearchParams("tab=team"), false)).toBe("team");
    expect(tabOf(new URLSearchParams("tab=projects"), false)).toBe("projects");
    expect(tabOf(new URLSearchParams("tab=settings"), false)).toBe("settings");
    expect(tabOf(new URLSearchParams("tab=nope"), false)).toBe("overview");
    expect(tabOf(new URLSearchParams("tab=settings"), true)).toBe("overview");
  });
  test("header: tab links carry ?tab=, the open one is aria-current; Default has no Settings tab", () => {
    const html = header(base, "team");
    expect(html).toContain('href="#/divisions/frontend?tab=team" aria-current="page"');
    expect(html).toContain('href="#/divisions/frontend"');
    expect(html).toContain('href="#/divisions/frontend?tab=settings"');
    expect(html).toContain("Start manager");
    expect(html).toContain('aria-label="More actions for Frontend"');
    expect(html).toContain("1 manager running");
    expect(html).toContain("sm:sticky");
    expect(header({ ...base, implicit: true, name: "Default" }, "overview")).not.toContain("tab=settings");
  });
  test("header: no ⋯ menu without edit rights", () => {
    expect(header(base, "overview", false)).not.toContain("More actions");
  });
});

describe("team tab", () => {
  test("grid by default: a card per member linking to the agent page, with tagline, model in words and Off only when off", () => {
    const html = team(base, true);
    expect(html).toContain('href="#/agents/coder"');
    expect(html).toContain("after:absolute after:inset-0"); // the whole card is the link
    expect(html).toContain("Ships the smallest change that works, with tests.");
    expect(html).toContain(">Everyday model</span>"); // the tier in plain words, not the raw "work" chip
    expect(html).not.toContain(">On</span>"); // being on is normal: no badge
    expect(html).toContain(">Off</span>");
    expect(html).toContain('aria-label="Select coder"');
    expect(html).toContain('aria-label="More actions for coder"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?Grid/);
    expect(html).toContain("Add agents");
    expect(html).not.toContain("<table");
  });
  test("Default's team is edited like any division when writable; read-only shows the note and links only", () => {
    const dflt = { ...base, id: "default", name: "Default", implicit: true };
    const ro = team(dflt, false);
    expect(ro).toContain("Agents you create or install join no team until you add them here or to a division.");
    expect(ro).toContain('href="#/agents/coder"');
    expect(ro).not.toContain("Select coder");
    expect(ro).not.toContain("Add agents");
    const rw = team(dflt, true);
    expect(rw).toContain('aria-label="Select coder"');
    expect(rw).toContain("Add agents");
  });
  test("empty team: says so and offers Add agents", () => {
    const html = team({ ...base, roster: [] }, true);
    expect(html).toContain("No agents on this team yet");
    expect(html).toContain("Add agents");
  });
});

describe("projects tab", () => {
  test("lists each folder with its menu and explains plain claude and /restart", () => {
    const html = renderToStaticMarkup(<DivisionProjects division={{ ...base, projects: ["/w/app"] }} editable busy={false} onWrite={noWrite} />);
    expect(html).toContain("/w/app");
    expect(html).toContain('aria-label="More actions for w/app"');
    expect(html).toContain("Add project");
    expect(html).toContain("Plain claude in these folders opens Frontend&#x27;s manager.");
    expect(projectsNote("Frontend")).toContain("/restart");
  });
  test("empty state when no project uses it", () => {
    expect(renderToStaticMarkup(<DivisionProjects division={base} editable busy={false} onWrite={noWrite} />)).toContain("No project uses Frontend yet");
  });
  test("add sends the folder; remove sends it and Undo adds it back", async () => {
    const w = recordingWrite();
    await addProject(w.onWrite, base, "/w/app");
    await removeProject(w.onWrite, base, "/w/app");
    expect(w.bodies.map((b) => b.body)).toEqual([{ add: "/w/app" }, { remove: "/w/app" }]);
    expect(w.bodies[0]!.url).toBe("/api/divisions/frontend/projects");
    expect(w.notices[1]!.text).toBe("w/app no longer opens Frontend.");
    w.notices[1]!.undo!();
    await Bun.sleep(0);
    expect(w.bodies.at(-1)!.body).toEqual({ add: "/w/app" });
  });
});

describe("settings tab", () => {
  const settings = (d: DivisionView) => renderToStaticMarkup(<DivisionSettings division={d} otherNames={["Default"]} busy={false} onWrite={noWrite} onDelete={() => {}} />);
  test("cards; Approved scope with its callout only for a security division; no unsaved bar while clean", () => {
    const html = settings(base);
    for (const t of ["General", "Look", "Danger zone"]) expect(html).toContain(`>${t}</span></h2>`);
    expect(html).not.toContain("Approved scope");
    expect(html).not.toContain("You have unsaved changes");
    const sec = settings({ ...base, template: "security" });
    expect(sec).toContain("Approved scope");
    expect(sec).toContain("Red-team agents get no work");
  });
  test("dirty tracks edits (trimmed), Discard's draftOf restores the saved values", () => {
    const v = draftOf(base);
    expect(draftDirty(v, base)).toBe(false);
    expect(draftDirty({ ...v, name: " Frontend " }, base)).toBe(false);
    expect(draftDirty({ ...v, color: "blue" }, base)).toBe(true);
    expect(draftDirty(draftOf(base), base)).toBe(false);
  });
  test("name validation: required and unique (case-insensitive)", () => {
    expect(nameError("  ", [])).toBe("Give the division a name.");
    expect(nameError("default", ["Default"])).toBe("A division named default already exists.");
    expect(nameError("Web", ["Default"])).toBeNull();
  });
  test("DivisionLook: compact named icon and colour swatches in labelled radio groups", () => {
    const html = renderToStaticMarkup(<DivisionLook name="Frontend" icon="palette" color="blue" onChange={() => {}} />);
    expect(html.match(/role="radiogroup"/g)).toHaveLength(2);
    expect(html.match(/type="radio"/g)).toHaveLength(14);
    for (const label of ["Layers", "Design", "Server", "Docs", "Release", "Security", "Research", "Code", "Slate", "Blue", "Green", "Amber", "Red", "Purple"]) expect(html).toContain(`<span class="sr-only">${label}</span></label>`);
    expect(html).toContain(`checked="" value="palette"`);
    expect(html).toContain(`checked="" value="blue"`);
  });
});

describe("delete", () => {
  test("armed only by the exact name; the button starts disabled", () => {
    expect(deleteArmed("Frontend", "Frontend")).toBe(true);
    expect(deleteArmed("  Frontend ", "Frontend")).toBe(true);
    expect(deleteArmed("frontend", "Frontend")).toBe(false);
    expect(deleteArmed("", "Frontend")).toBe(false);
    const html = renderToStaticMarkup(<DeleteForm name="Frontend" busy={false} onCancel={() => {}} onConfirm={() => {}} />);
    expect(html).toContain("<strong");
    expect(html).toMatch(/type="submit"[^>]*disabled=""[^>]*>Delete division/);
  });
  test("a 412 says Divisions changed elsewhere, never 'This agent changed'", () => {
    const text = divisionFailure(new ApiWriteError("POST", "/api/divisions", 412, "stale")).text;
    expect(text).toBe("Could not save. Divisions changed in another tab or the CLI. Reloaded the latest version; try again.");
    expect(divisionFailure(new ApiWriteError("POST", "/api/divisions", 400, "bad name")).text).toBe("bad name");
  });
});

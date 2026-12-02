import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentRow } from "../src/server/agents.types.ts";
import type { DivisionsResponse } from "../src/server/divisions.types.ts";
import { DivisionCreate } from "../src/web/components/division.create.tsx";
import { memberColumns } from "../src/web/components/division.member.tsx";
import { SearchBox, SEARCH_DEBOUNCE_MS } from "../src/web/components/market.browse.tsx";
import { StatusDot } from "../src/web/components/managers.unified.cells.tsx";
import { menuStep } from "../src/web/components/ui/popover.tsx";
import { deleteAnswer, editAnswer, ownerLabel } from "../src/web/lib/agents.owner.ts";
import { nameError } from "../src/web/lib/divisions.view.ts";
import { focusInitial } from "../src/web/lib/dialog.focus.ts";

// test-only fixtures
const hired = {
  name: "pentester", kind: "custom", source: "file", origin: undefined,
  hired_from: { source: "market", ref: "m.example/acme-sec/pentester", version: "1.4.0", hired_at: "2026-11-20T00:00:00Z" },
} as unknown as AgentRow;

describe("hired market agent ownership", () => {
  test("says where it was hired from, not that you made it", () => {
    expect(ownerLabel(hired)).toBe("Hired from m.example (acme-sec)");
    const edit = editAnswer(hired, true);
    expect(edit.yes).toBe(true);
    expect(edit.why).toContain("Keep mine or Take update");
    expect(edit.why).not.toContain("you made it");
    expect(deleteAnswer(hired, true)).toEqual({ yes: true, why: "firing it removes your hired copy" });
  });
});

describe("menu keys", () => {
  test("arrows wrap, Home and End jump, other keys are ignored", () => {
    expect(menuStep("ArrowDown", 2, 3)).toBe(0);
    expect(menuStep("ArrowUp", 0, 3)).toBe(2);
    expect(menuStep("Home", 1, 3)).toBe(0);
    expect(menuStep("End", 1, 3)).toBe(2);
    expect(menuStep("Enter", 1, 3)).toBeNull();
  });
});

describe("duplicate division name", () => {
  const data: DivisionsResponse = {
    items: [{ id: "security", name: "Security", purpose: "", manager: "manager", agent: "security-manager", implicit: false, roster: [], rules: "", scope: "", labels: {}, template: null, icon: null, color: null, scope_missing: false, warning: null, projects: [], pack: null }],
    pool: [], templates: [{ id: "security", name: "Security", purpose: "", roster: [], slots: [], labels: {} }] as unknown as DivisionsResponse["templates"],
    limits: { warn: 15, max: 30 }, etag: "e",
  };
  test("the message names the clash, ignoring case and spaces", () => {
    expect(nameError(" security ", ["Security"])).toBe("A division named security already exists.");
    expect(nameError("Frontend", ["Security"])).toBeNull();
  });
  test("the wizard starts on the template step without a warning", () => {
    const html = renderToStaticMarkup(<DivisionCreate open data={data} onClose={() => {}} onReload={() => {}} />);
    expect(html).not.toContain("already exists");
  });
});

describe("market search", () => {
  test("has a visible Search button and debounces typing at 300 ms", () => {
    expect(SEARCH_DEBOUNCE_MS).toBe(300);
    const html = renderToStaticMarkup(<SearchBox q="lint" onSearch={() => {}} />);
    expect(html).toContain('type="submit"');
    expect(html).toContain(">Search</button>");
    expect(html).toContain('value="lint"');
  });
});

describe("optimistic manager state", () => {
  test("a pending label replaces the status label", () => {
    const r = { status: { key: "working", label: "Working", tone: "info" } } as Parameters<typeof StatusDot>[0]["r"];
    expect(renderToStaticMarkup(<StatusDot r={r} />)).toContain("Working");
    expect(renderToStaticMarkup(<StatusDot r={r} pending="Stopping…" />)).toContain("Stopping…");
  });
});

describe("tap targets", () => {
  test("team select checkboxes sit in a 44 px label on phones", () => {
    const cols = memberColumns({ selected: new Set(), onSelect: () => {}, allSelected: false, onSelectAll: () => {} });
    const html = renderToStaticMarkup(<>{cols[0]!.header}</>);
    expect(html).toMatch(/<label[^>]*max-sm:size-11/);
  });
});

describe("dialog initial focus", () => {
  test("focuses the first field, else the primary action", () => {
    const calls: string[] = [];
    const el = (name: string) => ({ focus: () => calls.push(name) }) as unknown as HTMLElement;
    const dlg = (field: HTMLElement | null) => ({ querySelector: (sel: string) => (sel.startsWith("input") ? field : null) }) as unknown as HTMLElement;
    focusInitial(dlg(el("field")), el("primary"));
    focusInitial(dlg(null), el("primary"));
    expect(calls).toEqual(["field", "primary"]);
  });
});

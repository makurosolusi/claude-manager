import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CAPABILITIES } from "../src/policy/policy.presets.ts";
import type { Capability, Decision } from "../src/policy/policy.types.ts";
import type { PolicyResponse, PolicyRow } from "../src/server/policy.types.ts";
import type { Overlay } from "../src/policy/policy.overlays.ts";
import type { AuditRow } from "../src/server/policy.types.ts";
import { auditColumns } from "../src/web/components/policy.audit.columns.tsx";
import { PolicyCell } from "../src/web/components/policy.cell.tsx";
import { CellWriteFeedback } from "../src/web/components/policy.cell.notice.tsx";
import { type CellChange, type SavedChange, undoOf } from "../src/web/lib/policy.cell.write.ts";
import { ExtraNote, PolicyMatrix } from "../src/web/components/policy.matrix.tsx";
import { cellOverlay, overlayLabel, overlayTip } from "../src/web/lib/authority.client.ts";
import { allowConfirm, needsConfirm } from "../src/web/lib/policy.matrix.ts";

const DEFAULTS: Partial<Record<Capability, Decision>> = { push: "ask", secrets: "deny", control: "ask" };
const row = (name: string, kind: PolicyRow["kind"]): PolicyRow => ({
  row: name, kind,
  cells: Object.fromEntries(CAPABILITIES.map((c: Capability) => [c, { decision: DEFAULTS[c] ?? "default", source: "preset" }])) as PolicyRow["cells"],
});
// test-only response; `config.escalate: true` mimics an old stored policy that still carries the key
const policy = { status: "enforced", reasons: [], config: { enabled: true, preset: "balanced", scope: "user", overrides: {}, escalate: true }, rows: [row("coder", "preset")],
  settings_path: null, hook_command: null, hook_source: "binary", can_apply: true, installed_scopes: [], warnings: [], audit_summary: [], sleep: null, etag: "e1" } as unknown as PolicyResponse;
const html = (editable: boolean) => renderToStaticMarkup(createElement(PolicyMatrix, { policy, editable, onChanged: () => {}, onFailure: () => {} }));
const selectOf = (out: string, cell: string) => {
  const from = out.slice(out.indexOf(`data-cell="${cell}"`));
  return from.slice(0, from.indexOf("</select>"));
};

describe("matrix UI", () => {
  test("12 capability columns; Secrets, Settings and Delete (with their full names as tooltips) at the end", () => {
    expect(CAPABILITIES).toHaveLength(12);
    const head = html(true).match(/<thead>.*?<\/thead>/s)![0];
    expect(head.match(/<th /g)).toHaveLength(13); // Agent + 12
    expect(head).toContain(">Secrets (.env, keys)</th>");
    expect(head).toMatch(/>Settings<\/span><span[^>]*role="tooltip"[^>]*>Change claude-manager settings</);
    expect(head).toMatch(/>Delete<\/span><span[^>]*role="tooltip"[^>]*>Delete folders \(rm -r\)</);
    expect(head).not.toContain("Control");
  });

  test("all 12 cells of a row are editable selects with Allow / Ask / Block / Default, labelled in plain words", () => {
    const out = html(true);
    for (const cap of CAPABILITIES) {
      const select = selectOf(out, `coder.${cap}`);
      for (const [v, label] of [["allow", "Allow"], ["ask", "Ask"], ["deny", "Block"], ["default", "Default"]]) expect(select).toMatch(new RegExp(`<option value="${v}"[^>]*>${label}</option>`));
    }
    expect(out).toContain('aria-label="coder Change claude-manager settings"');
    expect(out).not.toContain(">Deny<");
  });

  test("a row with extraPaths shows them under its name; a row without shows nothing", () => {
    const steward = { ...row("steward", "preset"), extraPaths: { globs: ["~/.claude/CLAUDE.md", "~/.claude/agents/**"], source: "override" as const } };
    const out = renderToStaticMarkup(createElement(PolicyMatrix, { policy: { ...policy, rows: [row("coder", "preset"), steward] }, editable: true, onChanged: () => {}, onFailure: () => {} }));
    // first render: privacy mode is not known yet, so the paths stay hidden
    expect(out).toContain("Also allowed outside the project: Hidden in privacy mode");
    expect(out).not.toContain("~/.claude/CLAUDE.md");
    expect(renderToStaticMarkup(createElement(ExtraNote, { r: steward, hidden: false }))).toContain("Also allowed outside the project: <code>~/.claude/CLAUDE.md, ~/.claude/agents/**</code>");
    expect(out).toContain("policy set-paths steward");
    expect(html(true)).not.toContain("Also allowed outside the project");
  });

  test("Secrets keeps the stored deny (shown as Block) and Settings shows Ask", () => {
    const out = html(true);
    expect(selectOf(out, "coder.secrets")).toContain('<option value="deny" selected="">Block</option>');
    expect(selectOf(out, "coder.control")).toContain('<option value="ask" selected');
  });

  test("title and subtitle are the plain ones; no save bar, no escalation copy", () => {
    const out = html(true);
    expect(out).toContain("What each agent may do");
    expect(out).toContain("Your choices are final. Push, Secrets and Change claude-manager settings start as Ask or Block — change them like any other cell.");
    expect(out).not.toMatch(/escalat|go to the manager|Discard|unsaved/i);
  });

  test("read-only mode shows labels, no selects", () => {
    const out = html(false);
    expect(out).not.toContain("<select");
    expect(out).toContain(">Block<");
  });
});

describe("Allow confirm", () => {
  test("only Allow on Push, Secrets or Settings needs a confirm", () => {
    for (const cap of ["push", "secrets", "control"] as const) {
      expect(needsConfirm(cap, "allow")).toBe(true);
      for (const d of ["ask", "deny", "default"] as const) expect(needsConfirm(cap, d)).toBe(false);
    }
    for (const cap of ["read", "edit", "test", "shell", "web", "agents", "git", "mcp"] as const) expect(needsConfirm(cap, "allow")).toBe(false);
  });

  test("the confirm names the agent and the action, and its button repeats the verb", () => {
    expect(allowConfirm("coder", "push")).toMatchObject({ title: "Allow coder to push?", confirm: "Allow coder to push" });
    expect(allowConfirm("coder", "push").body).toContain("coder will push, publish, deploy and release without asking you.");
    expect(allowConfirm("coder", "secrets").body).toContain("read secrets");
    expect(allowConfirm("coder", "control").title).toBe("Allow coder to change claude-manager settings?");
    for (const cap of ["push", "secrets", "control"] as const) expect(allowConfirm("coder", cap).body).toContain("Nothing overrides an Allow.");
  });
});

describe("Saved · Undo", () => {
  const change: CellChange = { row: "coder", cap: "shell", from: "ask", to: "deny" };
  const feedback = (saved: SavedChange | null, confirm: CellChange | null = null) => renderToStaticMarkup(createElement(CellWriteFeedback, {
    w: { busy: false, saved, canUndo: true, confirm, confirmed: () => {}, cancel: () => {}, undo: () => {}, close: () => {} },
  }));

  test("Undo puts the previous value back on the same cell", () => {
    expect(undoOf(change)).toEqual({ row: "coder", cap: "shell", from: "deny", to: "ask" });
    expect(undoOf(undoOf(change))).toEqual(change);
  });

  test("a save shows the change with Undo; the undo itself shows no second Undo", () => {
    const saved = feedback({ ...change, undone: false });
    expect(saved).toContain("Saved · coder · Run shell commands: Block");
    expect(saved).toMatch(/<button[^>]*>Undo<\/button>/);
    expect(saved).toContain('aria-live="polite"');
    const undone = feedback({ ...undoOf(change), undone: true });
    expect(undone).toContain("Undone · coder · Run shell commands is back to Ask");
    expect(undone).not.toContain(">Undo<");
    expect(feedback(null)).not.toContain("Saved");
  });

  test("Allow on Push opens the confirm with its own verb button", () => {
    const out = feedback(null, { row: "coder", cap: "push", from: "ask", to: "allow" });
    expect(out).toContain("Allow coder to push?");
  });
});

describe("temporary permissions in the matrix", () => {
  const until = new Date(Date.now() + 3_600_000).toISOString(); // test-only
  const at = new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const ov = (over: Partial<Overlay> = {}): Overlay => ({ id: "o1", row: "coder", cap: "push", until, by: "sleep", ...over });
  const cell = (cap: Capability, overlay?: Overlay) =>
    renderToStaticMarkup(createElement(PolicyCell, { row: row("coder", "preset"), cap, editable: false, onChange: () => {}, overlay }));

  test("the label is a short 'until HH:MM'; the tooltip says who granted it and why", () => {
    expect(overlayLabel(ov())).toBe(`until ${at}`);
    expect(overlayLabel(ov({ until: "2026-12-05T07:00:00.000Z" }), Date.parse("2026-11-29T07:00:00.000Z"))).toMatch(/^until \w{3} \d+$/); // days away: the date
    expect(overlayTip(ov())).toBe(`Allowed until ${at} by sleep mode.`);
    expect(overlayTip(ov({ by: "owner", reason: "release day" }))).toBe(`Allowed until ${at} by you. Reason: release day.`);
    expect(overlayTip(ov({ by: "manager:abc12345-ffff", reason: "run the build." }))).toBe(`Allowed until ${at} by Manager abc12345. Reason: run the build.`);
  });

  test("cellOverlay picks the longest unexpired one on that exact cell", () => {
    const later = new Date(Date.now() + 7_200_000).toISOString();
    const list = [ov(), ov({ id: "o2", until: later }), ov({ id: "o3", cap: "git", until: later }), ov({ id: "o4", until: "2020-01-01T00:00:00Z" })];
    expect(cellOverlay(list, "coder", "push")?.id).toBe("o2");
    expect(cellOverlay(list, "tester", "push")).toBeUndefined();
    expect(cellOverlay([ov({ until: "2020-01-01T00:00:00Z" })], "coder", "push")).toBeUndefined();
  });

  test("an Ask cell shows the clock label with a keyboard-reachable tooltip; a Block cell never does", () => {
    const out = cell("push", ov({ by: "owner" }));
    expect(out).toContain(`</svg>until ${at}`);
    expect(out).toMatch(/tabindex="0"[^>]*aria-describedby/);
    expect(out).toContain(`role="tooltip"`);
    expect(out).toContain(`Allowed until ${at} by you.`);
    expect(out).not.toMatch(/\(you\)|\(sleep\)/);
    expect(cell("secrets", ov({ cap: "secrets" }))).not.toContain("until");
    expect(cell("push")).not.toContain("until");
  });
});

describe("audit decision badge", () => {
  const decision = auditColumns().find((c) => c.id === "decision")!;
  const badge = (rule: string) => renderToStaticMarkup(decision.cell({ ts: "2026-01-01T00:00:00Z", role: "coder", tool: "Bash", cap: "shell", decision: "deny", rule } as AuditRow) as never);

  test("a new row shows its decision; a legacy manager-answered row is neutral, never Escalated", () => {
    expect(badge("role:coder.shell")).toContain(">deny<");
    const legacy = badge("escalated:role:coder.shell");
    expect(legacy).toContain("deny (manager)");
    expect(legacy).not.toMatch(/escalat/i);
  });
  test("a worker Ask sent to its manager reads \"deny (to manager)\"", () => {
    expect(badge("to-manager:role:coder.shell")).toContain("deny (to manager)");
  });
  test("a worker call covered by the owner's order reads \"allow (your order)\"", () => {
    expect(badge("order-worker:control")).toContain("allow (your order)");
  });
});

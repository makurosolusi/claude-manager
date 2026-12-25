import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ListFilter } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { CAPABILITIES, DECISIONS } from "../src/policy/policy.presets.ts";
import type { Capability, Decision } from "../src/policy/policy.types.ts";
import type { PolicyResponse, PolicyRow } from "../src/server/policy.types.ts";
import { CopyButton } from "../src/web/components/agent.copy.tsx";
import { HandSetCells } from "../src/web/components/agent.permissions.tsx";
import { AGENT_HIDEABLE, agentColumns } from "../src/web/components/agents.columns.tsx";
import { FacetFilter } from "../src/web/components/facet.filter.tsx";
import { AbilitiesView } from "../src/web/components/manager.abilities.tsx";
import { grantLabel, ScopeEditor } from "../src/web/components/policy.authority.scope.tsx";
import { ProtectionCard } from "../src/web/components/protection.card.tsx";
import { ProtectionCells } from "../src/web/components/protection.cells.tsx";
import { TableToolbar } from "../src/web/components/table.toolbar.tsx";
import { CAP_PLAIN, DECISION_EN, DECISION_LABEL, modeSaved } from "../src/web/lib/protection.text.ts";

const row = (name: string, kind: PolicyRow["kind"], set: Partial<Record<Capability, Decision>> = {}): PolicyRow => ({
  row: name, kind, cells: Object.fromEntries(CAPABILITIES.map((c) => [c, { decision: set[c] ?? "default", source: set[c] ? "override" : "preset" }])) as PolicyRow["cells"],
});
const rows = [row("main", "main", { delete: "ask" }), row("coder", "preset", { push: "deny" })];
const config = { enabled: true, protect: "manager", scope: "user", overrides: {} } as PolicyResponse["config"];
const policy = { protect: "manager" as const, rows, config, can_apply: false };
const noop = () => {};

beforeEach(() => setCurrentLang("id"));
afterEach(() => setCurrentLang("en"));

describe("Protection and Agents in Indonesian", () => {
  test("the pages show no English sentence", () => {
    const out = [
      <ProtectionCard policy={policy} writable busy={false} onChange={noop} />,
      <ProtectionCells policy={{ ...policy, can_apply: true }} writable busy={false} onSave={noop} />,
      <ScopeEditor delegation={{ caps: ["push"], maxTtlMin: 240 }} readOnly={false} busy={false} onSave={noop} />,
      <HandSetCells row={rows[0]} agent="tester" />,
      <AbilitiesView manager={{ id: "m1", model: "opus" }} policy={policy} authority={{ delegation: { caps: ["push"], maxTtlMin: 60 }, overlays: [] } as never} workers={[{ status: "running" }]}
        budget={{ settings: { enabled: true }, state: { spentTodayUsd: 1, limitTodayUsd: 5, level: "ok", perManager: { m1: { spentTodayUsd: 1, limitTodayUsd: 2, level: "ok" } } } } as never} />,
      <FacetFilter facet={{ id: "f", label: "Model", icon: ListFilter, options: [], selected: [], onChange: noop }} />,
      <TableToolbar onReset={noop} search={{ value: "x", onChange: noop, placeholder: "p", label: "l" }} group={{ value: "a", options: [{ value: "a", label: "A" }], onChange: noop }} />,
      <CopyButton text="t" label="l" withLabel />,
    ].map((el) => renderToStaticMarkup(el).replaceAll("&#x27;", "'")).join("\n");
    for (const id of ["Protection", "Biarkan manager memutuskan", "Perlu aplikasi yang terpasang", "coder · Push dan publish: ", "Blokir", "Tambah", "Atur ulang semua", "Izin berlaku paling lama", "4 jam", "Risiko tinggi",
      "Diatur sendiri", "Budget", "coder tidak boleh melakukan push.", "Sesi Anda harus bertanya dulu sebelum menghapus folder.", "perkiraan $1,00 dari $5,00", "1 helper: 1 berjalan", "Ubah di Settings › Protection", "Atur ulang", "Kelompok", "Salin"]) expect(out).toContain(id);
    // Protection and Budget are Settings sections, and "helper" is the Indonesian word too.
    for (const en of ["Let the manager", "Ask me", "Needs the installed", "Push and publish", ">Block<", "may not", "must ask", "Remove", ">Add<", "Reset", "Grants last", "High risk", "Advanced", "Set by hand", "Set for every",
      "spent est.", "It runs on", "Change", "Group", ">Copy<", ">default<"]) expect(out).not.toContain(en);
  });

  test("columns, labels and toasts follow the language of the moment", () => {
    expect(agentColumns(undefined, undefined, false, false).map((c) => c.header)).toEqual(["Agent", "Kapan dipakai", "Model", "Tools", "Diatur sendiri", "Permintaan (30 hr)", "Biaya (perkiraan)", "Terakhir dipakai"]);
    expect(AGENT_HIDEABLE.find((c) => c.id === "cost")!.label).toBe("Biaya");
    expect(DECISIONS.map((d) => DECISION_LABEL[d])).toEqual(["Izinkan", "Tanya", "Blokir", "Bawaan"]);
    expect([CAP_PLAIN.delete, grantLabel(90), modeSaved("ask", true)]).toEqual(["Menghapus folder", "90 menit", "Dibatalkan · Protection: Tanya saya"]);
    setCurrentLang("en");
    expect(AGENT_HIDEABLE.find((c) => c.id === "cost")!.label).toBe("Cost");
    expect(DECISIONS.map((d) => DECISION_LABEL[d])).toEqual(DECISIONS.map((d) => DECISION_EN[d]));
  });

  test("the values that are saved stay the stored ones", () => {
    const out = renderToStaticMarkup(<ProtectionCells policy={{ ...policy, can_apply: true }} writable busy={false} onSave={noop} />);
    for (const value of ["coder", "push", "delete", ...DECISIONS]) expect(out).toContain(`value="${value}"`);
  });
});

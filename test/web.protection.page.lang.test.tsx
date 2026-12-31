import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { setCurrentLang } from "../src/lang/lang.ts";
import { SLEEP_NO_END } from "../src/policy/policy.sleep.constants.ts";
import { MODE_TEXT, SKIP_RISK } from "../src/policy/preset.builtin.ts";
import { AuthorityBody } from "../src/web/components/policy.authority.tsx";
import { SleepForm } from "../src/web/components/policy.sleep.form.tsx";
import { SleepActive, SleepEnded } from "../src/web/components/policy.sleep.status.tsx";
import { PresetCards } from "../src/web/components/preset.cards.tsx";
import { PresetEditor } from "../src/web/components/preset.editor.tsx";
import { SettingsNav } from "../src/web/components/settings.nav.tsx";
import { cardText, nameProblemText, noteText,skipRisk, whyNot } from "../src/web/lib/presets.text.ts";
import { SECTIONS, searchSettings } from "../src/web/lib/settings.registry.ts";
import type { PolicyResponse, SleepView } from "../src/server/policy.types.ts";
import type { PresetView } from "../src/server/presets.types.ts";

beforeEach(() => setCurrentLang("id"));
afterEach(() => setCurrentLang("en"));

const html = (el: ReactElement) => renderToStaticMarkup(el).replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
const noop = () => {};

const skip: PresetView = {
  id: "skip", name: MODE_TEXT.bypassPermissions.label, ready: true, mode: "bypassPermissions", overrides: {},
  bestFor: "Best for speed when you know the risk, in a container or VM.",
  itself: MODE_TEXT.bypassPermissions.itself, asks: MODE_TEXT.bypassPermissions.asks, never: MODE_TEXT.bypassPermissions.never,
} as unknown as PresetView;

const sleep = { state: "asleep", since: "2026-12-24T20:00:00.000Z", until: SLEEP_NO_END, projectDir: "/tmp/shop", sessions: [], counts: { queued: 2, decisions: 0, managerDecisions: 1 } } as unknown as SleepView;

test("section names are English, the search box is Indonesian, and search matches both languages", () => {
  const out = html(<SettingsNav active="protection" />);
  for (const word of ["Cari pengaturan", "General", "Notifications", "Messages", "Voice", "Protection", "Budget", "Feedback", "System"]) expect(out).toContain(word);
  for (const word of ["Search settings", "Umum", "Notifikasi", "Perlindungan", "Anggaran", "Masukan", "Sistem"]) expect(out).not.toContain(word);
  expect(SECTIONS.find((s) => s.id === "protection")!.description).toBe("Apa yang Claude lakukan sendiri dan apa yang ditanyakannya dulu kepada Anda.");
  for (const q of ["protection", "perlindungan", "rincian log", "log detail"]) expect(searchSettings(q).map((e) => e.section)).toContain("protection");
});

test("preset cards and editor are Indonesian, the mode names stay Claude Code's", () => {
  const cards = html(<PresetCards presets={[skip]} active="skip" busy={false} writable canApply onPick={noop} onEdit={noop} onDuplicate={noop} onDelete={noop} />);
  expect(cards).toContain(skip.name);
  for (const word of ["Aktif", "Gandakan", "Sendiri:", "Bertanya:", "Tidak pernah:", "Bawaannya: agent bekerja tanpa bertanya."]) expect(cards).toContain(word);
  expect(noteText("Claude Code refuses this for the root account.")).toBe("Claude Code menolak ini untuk akun root.");
  for (const word of ["By itself:", "Asks:", "Never:", ">Active<", "Duplicate", skip.bestFor, skip.itself, skip.asks, skip.never]) expect(cards).not.toContain(word);
  const policy = { protect: "off", config: null, rows: [], can_apply: true, sleep: null, etag: "e" } as unknown as PolicyResponse;
  const editor = html(<PresetEditor title="Ubah preset" saveLabel="Simpan preset" start={{ name: "", mode: "bypassPermissions", overrides: {}, notes: "" }} others={[]} blocked={{}} policy={policy} busy={false} error={null} activates onSave={noop} onCancel={noop} />);
  for (const word of ["Mode Claude Code", "Yang dilakukan preset ini", "Diatur sendiri", "Tidak jadi"]) expect(editor).toContain(word);
  for (const word of ["Set by hand", "What this does", ">Cancel<", MODE_TEXT.bypassPermissions.itself]) expect(editor).not.toContain(word);
  expect(skipRisk()).toContain("tanpa ada yang menghentikannya lebih dulu");
  expect(skipRisk()).not.toBe(SKIP_RISK);
  expect(nameProblemText("a/b", [])).toBe("Pakai huruf, angka, spasi, dan tanda baca, tanpa garis miring.");
  expect(cardText({ ...skip, ready: false }).bestFor).toBe("Preset buatan Anda.");
});

test("the reason presets can't be applied is chosen from the server's fields, not from its text", () => {
  const project = { scope: "project" } as PolicyResponse["config"];
  expect(whyNot("server words", { can_apply: false, config: null })).toBeNull();
  expect(whyNot("server words", { can_apply: true, config: project })!.text).toContain("hanya terpasang di satu proyek");
  expect(whyNot("server words", { can_apply: true, config: null })).toEqual({ text: "Penyiapan claude-manager belum dilakukan.", setUp: true });
  expect(whyNot(null, { can_apply: true, config: null })).toBeNull();
});

test("sleep form, sleep status and grants are Indonesian", () => {
  const policy = { protect: "on", sleep: null } as unknown as PolicyResponse;
  const form = html(<SleepForm policy={policy} busy={false} onStart={noop} />);
  for (const word of ["Bangun pukul", "Semua sesi Claude di komputer ini", "Semua sesi tidak meminta izin", "Sampai saya bangunkan", "Mulai mode tidur"]) expect(form).toContain(word);
  for (const word of ["Wake at", "All Claude sessions on this machine", "Until I wake it", "Apply to", "Start sleep mode", "Advanced", "while you", "Tomorrow", "Today"]) expect(form).not.toContain(word);
  const status = html(<><SleepActive s={sleep} writable busy={false} onWake={noop} /><SleepEnded s={{ ...sleep, state: "ended" } as SleepView} onRead={noop} /></>);
  for (const word of ["Tidur sampai Anda bangunkan", "2 hal disimpan untuk Anda", "Bangunkan sekarang", "Lihat laporan", "Tandai sudah dibaca"]) expect(status).toContain(word);
  for (const word of ["Sleeping until", "saved for you", "Wake now", "View report", "While you slept", "you wake it"]) expect(status).not.toContain(word);
  const data = { delegation: { caps: ["read" as const], maxTtlMin: 720 }, policyEnabled: false, overlays: [], today: { granted: 0, used: 0 }, etag: "e" };
  const grants = html(<AuthorityBody data={data} readOnly={false} busy={false} onSave={noop} onRevoke={noop} onRevokeAll={noop} />);
  for (const word of ["Manager bisa memberi helper-nya izin ini", "Izin sementara", "Hanya berpengaruh saat perlindungan menyala."]) expect(grants).toContain(word);
  for (const word of ["Managers can give", "Temporary permissions", "Only matters while", "Each one lets an agent"]) expect(grants).not.toContain(word);
});

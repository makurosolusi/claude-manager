import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { setCurrentLang } from "../src/lang/lang.ts";
import { confirmText, UpdateProgress } from "../src/web/components/update.card.tsx";
import { UpdateToast } from "../src/web/components/whatsnew.toast.tsx";
import { noteText } from "../src/web/lib/presets.text.ts";
import { finalNote } from "../src/web/lib/update.client.ts";
import { releaseDate, releaseLabel } from "../src/web/lib/whatsnew.filter.ts";
import { WhatsnewBody } from "../src/web/pages/whatsnew.page.tsx";
import type { UpdateRunState } from "../src/update/update.progress.ts";
import type { Release, WhatsnewView } from "../src/whatsnew/whatsnew.types.ts";

beforeEach(() => setCurrentLang("id"));
afterEach(() => setCurrentLang("en"));

const html = (el: ReactElement) => renderToStaticMarkup(el).replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
const noop = () => {};

const release: Release = {
  version: null, date: "2026-12-14",
  items: [{ id: "a", category: "fixed", title: "English entry title", body: "", highlight: true, links: [{ label: "Open logs", href: "#/logs" }] }],
} as unknown as Release;
const view = { version: "3.31.1", unread: 213, total: 2, releases: [release], seen: { version: "3.30.0", unreleasedIds: [], toastFor: null, marked: true } } as unknown as WhatsnewView;

test("the What's new page speaks Indonesian around the English entries", () => {
  const out = html(<WhatsnewBody view={view} older={[]} q="" cats={new Set()} onQuery={noop} onToggle={noop} onMarkAll={noop} onOlder={noop} onCloseError={noop} />);
  for (const word of ["What's new", "Versi terpasang","213 perubahan sejak kunjungan terakhir Anda", "Tandai semua sudah dilihat", "Cari perubahan", "Diperbaiki", "Perlu diperhatikan", "Belum dirilis", "1 perubahan", "Sorotan", "Coba", "Tampilkan yang lebih lama", "English entry title"]) expect(out).toContain(word);
  for (const word of ["Mark all as seen", "Search changes", "Highlights", "Show older", "Try it", "Unreleased"]) expect(out).not.toContain(word);
  expect([releaseLabel(release), releaseDate(release)]).toEqual(["Belum dirilis", "dibuat 14 Des 2026"]);
});

test("the update toast, dialog and notes are Indonesian", () => {
  const toast = html(<UpdateToast view={view} onClose={noop} />);
  expect(toast).toContain("Diperbarui ke 3.31.1 · 213 perubahan");
  expect(toast).toContain(">Lihat</a>");
  const run = { phase: "installing", from: "3.31.0", to: "3.31.1", done: 0, total: 0, step: "", error: "disk full" } as unknown as UpdateRunState;
  expect(html(<UpdateProgress run={run} />)).toContain("Memperbarui ke 3.31.1");
  expect(confirmText(0)).toContain("Chat dan helper tetap berjalan.");
  expect(finalNote({ ...run, phase: "rolled-back" })?.text).toBe("Pembaruan ke 3.31.1 tidak berhasil, jadi 3.31.0 dipakai lagi. Alasan: disk full");
});

const NOTES: [string, string][] = [
  ["Your organization set the starting mode to Plan.", "Organisasi Anda menetapkan mode awal ke Plan."],
  ["Your organization set the starting mode to Plan; it wins over the preset.", "Organisasi Anda menetapkan mode awal ke Plan; itu mengalahkan preset."],
  ["Turned off by ~/.claude/settings.json (disableBypassPermissionsMode).", "Dimatikan oleh ~/.claude/settings.json (disableBypassPermissionsMode)."],
  ["Turned off by your organization (disableAutoMode).", "Dimatikan oleh organisasi Anda (disableAutoMode)."],
  ["Auto isn't available here: turned off by your organization. With Auto, sessions start in Manual.", "Auto tidak tersedia di sini: dimatikan oleh organisasi Anda. Dengan Auto, sesi mulai dalam mode Manual."],
  ["Auto isn't available here: Claude Code 2.0.1 is too old. With Auto, sessions start in Manual.", "Auto tidak tersedia di sini: Claude Code 2.0.1 terlalu lama. Dengan Auto, sesi mulai dalam mode Manual."],
  ["Auto isn't available here: your model haiku doesn't support it. With Auto, sessions start in Manual.", "Auto tidak tersedia di sini: model Anda haiku tidak mendukungnya. Dengan Auto, sesi mulai dalam mode Manual."],
  ["Sessions there start in Accept edits.", "Sesi di sana mulai dalam mode Accept edits."],
  ["Claude Code ignores Auto set there and uses its built-in default.", "Claude Code mengabaikan Auto yang diatur di sana dan memakai bawaannya sendiri."],
  ["Claude Code ignores Skip permissions set there and starts in Manual.", "Claude Code mengabaikan Skip permissions yang diatur di sana dan mulai dalam mode Manual."],
];

test("server preset notes are mapped, unknown ones are shown as sent, and English is untouched", () => {
  for (const [en, id] of NOTES) expect(noteText(en)).toBe(id);
  expect(noteText("With no mode set, your Claude Code version starts in Auto only on some plans. Pick Auto to set it.")).toStartWith("Bila mode tidak diatur");
  for (const unknown of ["Something new from the server.", "Auto isn't available here: a new reason. With Auto, sessions start in Manual."]) expect(noteText(unknown)).toBe(unknown);
  setCurrentLang("en");
  for (const [en] of NOTES) expect(noteText(en)).toBe(en);
});

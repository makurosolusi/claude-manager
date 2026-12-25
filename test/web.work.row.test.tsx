import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang as setLang } from "../src/lang/lang.ts";
import { StepList } from "../src/web/components/work.panel.tsx";
import { WorkRow } from "../src/web/components/work.row.tsx";
import type { WorkRowItem } from "../src/web/lib/work.client.ts";
import type { WorkItem } from "../src/work/work.types.ts";

afterEach(() => setLang("en"));

const row: WorkItem = {
  kind: "work", id: "a:h1:2026-12-20", at: "2026-12-20T10:00:00.000Z", firstAt: "2026-12-20T09:00:00.000Z", day: "2026-12-20", sessionId: "s1", agentId: "h1",
  who: "coder", title: "Fix the cart", task: "T-7", project: "shop", counts: { commands: 12, files: 5, web: 2, helpers: 0, other: 0 }, costUsd: null,
};
const html = (item: WorkItem) => renderToStaticMarkup(createElement(WorkRow, { item, onOpen: () => {} }));

test("a helper's row in both languages, with no cost when none is known and no ids on screen", () => {
  const en = html(row);
  for (const t of ["Helper", "Fix the cart", "T-7", "12 commands, 5 file actions, 2 web", "Last active"]) expect(en).toContain(t);
  expect(en).not.toContain("$");
  expect(en).not.toContain("Running");
  expect(en).not.toContain("a:h1");
  expect(html({ ...row, costUsd: 1.5 })).toContain("$1.50");
  setLang("id");
  const id = html({ ...row, failed: 1 });
  for (const t of ["Helper","12 perintah, 5 aksi file, 2 web", "Terakhir aktif", "1 gagal"]) expect(id).toContain(t);
});

test("a manager's row shows its call name, else the role's name", () => {
  const manager: WorkRowItem = { ...(row as WorkRowItem), agentId: undefined, managerId: "m1", who: "manager", callName: "parrot" };
  expect(html(manager)).toContain("parrot");
  expect(html(manager)).not.toContain(">Max<");
  delete manager.callName;
  expect(html(manager)).toContain("Max");
});

test("model calls and problems draw in both languages", () => {
  const model: WorkItem = { kind: "model", id: "x", at: row.at, purpose: "memory_tidy", model: "claude-haiku-4-5", costUsd: null, state: "unknown" };
  const failed: WorkItem = { ...model, state: "failed", why: "limit" };
  const newer: WorkItem = { ...model, purpose: "from_a_newer_version", state: "failed", why: "new_reason" };
  expect(html(failed)).toContain("A usage limit was reached");
  expect(html(model)).toContain("Tidying the project&#x27;s memory");
  for (const t of ["Other AI work", "Something went wrong"]) expect(html(newer)).toContain(t);
  expect(html(newer)).not.toContain("newer_version");
  setLang("id");
  expect(html(failed)).toContain("Batas pemakaian tercapai");
  expect(html({ ...model, purpose: "vision_check" })).toContain("Mengecek apakah model bisa membaca gambar");
  expect(html(model)).toContain("Merapikan ingatan proyek");
  setLang("en");
  const problem: WorkItem = { kind: "problem", id: "p", at: row.at, where: "host", text: "disk slow", times: 3 };
  expect(html(model)).toContain("Background AI call");
  expect(html(model)).toContain("Haiku");
  for (const t of ["Small problem, 3 times", "Technical note", "disk slow"]) expect(html(problem)).toContain(t);
  setLang("id");
  expect(html(problem)).toContain("Catatan teknis");
  expect(html(model)).toContain("Hasil tidak diketahui");
  expect(html(problem)).toContain("Kendala kecil, 3 kali");
  // A plain sentence first; the raw error is folded away until asked for.
  expect(html(problem)).toContain("Ada yang tidak berjalan semestinya di aplikasi latar.");
  expect(html(problem)).toMatch(/<details[^>]*><summary[\s\S]*disk slow[\s\S]*<\/details>/);
  expect(html(problem)).not.toMatch(/<details[^>]* open/);
});

test("steps are named in plain words", () => {
  setLang("id");
  const out = renderToStaticMarkup(createElement(StepList, { steps: [{ id: "1", at: row.at, tool: "Bash", command: "bun test", failed: true }, { id: "2", at: row.at, tool: "mcp__notes__add" }] }));
  for (const t of ["Menjalankan perintah", "bun test", "Gagal", "Memakai notes add"]) expect(out).toContain(t);
});

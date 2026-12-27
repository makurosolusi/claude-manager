import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";

// test-only fixtures; titles and names are Indonesian so that any English left on screen is the board's own.
const steps: Board["steps"] = (["doing", "review", "next", "blocked", "done"] as const).map((state, i) => ({ id: `T-${i + 1}`, text: `Halaman ${i + 1}`, state, ...(state === "blocked" ? { why: "stopped by the watchdog" } : {}) }));
const board: Board = {
  managerId: "m1", at: "2026-12-14T10:00:00Z", steps,
  now: [
    { kind: "manager", who: "manager", task: "", last: "thinking", stalled: true },
    { kind: "shell", who: "shell", task: "", last: "background task", elapsedMin: 3, expectedMin: 2, stalled: false },
  ],
  debt: [
    { kind: "unpushed", text: "2 unpushed commits" }, { kind: "unreleased", text: "177 unreleased changes" }, { kind: "todo", text: "3 TODO/FIXME added" },
    { kind: "skipped", text: "1 skipped test" }, { kind: "unverified", text: "Halaman 9 was closed on an unverified report" },
  ],
  card: { at: "2026-12-14T10:00:00Z", state: "done-debt", done: ["Coder finished a task"], debt: [{ kind: "unreleased", text: "1 unreleased change" }], next: ["Halaman 6"], open: 1 },
};
const html = (b: Board | null, error: string | null = null) => renderToStaticMarkup(<WorkBoard board={b} loading error={error} onClose={() => {}} onAsk={() => {}} />);
const text = (out: string) => `${out.replace(/<[^>]*>/g, " ")} ${[...out.matchAll(/(?:aria-label|title)="([^"]*)"/g)].map((m) => m[1]).join(" ")}`;
const ENGLISH = /\b(Work board|Close|Now|Tasks|Debt|Last card|Doing|Review|Next|Blocked|Done|Not|Tests|Waiting|thinking|stalled|shell|background|min|unpushed|unreleased|skipped|finished|unverified|Unverified|Nothing|No|Loading|Could|Ask|Details|Open)\b/;
afterEach(() => setCurrentLang("en"));

test("every section of the board has its icon", () => {
  const out = html(board);
  for (const icon of ["activity", "list-todo", "triangle-alert", "history"]) expect(out).toContain(`lucide-${icon}`);
});

test("the whole board is Indonesian for an Indonesian owner", () => {
  setCurrentLang("id");
  const out = text(html(board)) + text(html(null)) + text(html({ ...board, now: [], steps: [], debt: [], card: null }));
  // "Work board" is the page's name and "Tasks" the card's, English in both languages.
  expect(out.replaceAll("Work board", " ").replaceAll("Tasks", " ")).not.toMatch(ENGLISH);
  for (const word of ["Sekarang", "Tasks","Berjalan", "Perlu dicek", "Berikutnya", "Macet", "Selesai", "Belum dirilis", "Belum diperiksa", "Tanya tentang Halaman 1","Memuat"]) expect(out).toContain(word);
  expect(text(html(null, "host"))).toContain("Work board tidak bisa dibaca: host");
});

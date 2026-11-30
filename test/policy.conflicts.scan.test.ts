import { describe, expect, test } from "bun:test";
import { scanText } from "../src/policy/policy.conflicts.scan.ts";

const caps = (line: string) => scanText(line).filter((h) => h.kind !== "browser").flatMap((h) => h.caps as string[]);

// test-only: rule lines in the owner's two languages.
describe("permission rules are conflicts", () => {
  test.each([
    ["- **Deploy/push:** jangan deploy/publish/`git push` (termasuk `--tags`) kecuali diperintah di pesan yang sama.", "push"],
    ["tunggu konfirmasi, jangan merge sendiri", "git"],
    ["Never push without my approval", "push"],
    ["Don't merge to main; wait for approval.", "git"],
    ["Don’t push.", "push"],
    ["You must not push. Never commit unless I ask", "git"],
    ["Push only when I ask.", "push"],
    ["Merge butuh persetujuan owner", "git"],
    ["- Do not commit or push unless explicitly told", "push,git"],
  ])("%s -> %s", (line, want) => expect(caps(line).join(",")).toBe(want));
});

describe("everything else is not", () => {
  test.each([
    "- **Deploy/push:** bila claude-manager aktif di project, ikuti matrix-nya: sel Push = Allow → push sendiri lalu laporkan; Ask/Block → lewat hierarki (worker → manager → owner). Perintah owner di chat berlaku sampai sesinya selesai. Tanpa claude-manager: jangan deploy/publish/`git push` kecuali diperintah. Rilis (tag/release) tetap disengaja: hanya atas permintaan owner.",
    "Jangan log PII (email/nama/HP/kartu → pakai ID atau masked), credential/session ID, atau payload sensitif penuh. Level: `error` perlu perhatian. Hapus debug log sebelum commit.",
    "- **Stub/placeholder** jangan merge ke branch utama tanpa tanda eksplisit + task terbuka.",
    "Never commit secrets",
    "Never force-push",
    "Never push --force",
    "Don't merge with failing tests",
    "If tests fail, don't push.",
    "Secrets: never commit.",
    "Don't push broken code",
    "Don't commit generated files without asking",
    "Never commit directly to main",
    "Never merge without review approval",
    "Never use a generic commit message",
    "Don't forget to push",
    "Follow the matrix: never push unless asked",
    "You are free to choose names in tests and edit style",
  ])("%s", (line) => expect(caps(line)).toEqual([]));
});

test("a grant names the action it frees", () => {
  expect(caps("You may delete build output without asking.")).toEqual(["delete"]);
  expect(caps("Push without asking")).toEqual(["push"]);
});

test("a long hostile line is scanned fast", () => {
  const t0 = performance.now();
  for (const n of [5, 20, 55]) for (const unit of ["push ", "push/", "git ", "you must "]) scanText(`${unit.repeat(n)}never push${"/push".repeat(5)} x. ${unit.repeat(n)}!`.repeat(3));
  for (const unit of ["push ", "push/", "git ", "jangan push, ", "you must ", " "]) scanText(`never push${unit.repeat(20_000)}x`);
  for (const unit of ["push ", "push/", "git ", "you "]) scanText(`${unit.repeat(20_000)}x`);
  expect(performance.now() - t0).toBeLessThan(2000);
});

import { describe, expect, test } from "bun:test";
import { plainLang, plainMarkers } from "../src/voice/voice.plain.ts";
import { UNVERIFIED_RE } from "../src/verify/verify.types.ts";

describe("plainMarkers", () => {
  test("[unverified r-…] becomes words in the owner's language", () => {
    expect(plainMarkers("Hasil lengkap [unverified r-a14ba54f] ada di sini.", "id")).toBe("Hasil lengkap (belum dicek ulang) ada di sini.");
    expect(plainMarkers("The fix is in [unverified r-a14ba54f].", "en")).toBe("The fix is in (not double-checked yet).");
  });
  test("every marker in the text, regardless of case", () => {
    expect(plainMarkers("[Unverified r-aaaa1111] dan [unverified r-bbbb2222]", "en")).toBe("(not double-checked yet) dan (not double-checked yet)");
  });
  test("lone [verify r-…] lines go; the sentence around them stays", () => {
    expect(plainMarkers("Selesai.\n[verify r-a14ba54f · risk low · verified]\nBerikutnya: menu.", "id")).toBe("Selesai.\nBerikutnya: menu.");
  });
  test("bare ids go, with the brackets around them and the space before", () => {
    expect(plainMarkers("Hasil pemeriksa (r-a14ba54f) sudah masuk, lihat r-0123abcd.", "id")).toBe("Hasil pemeriksa sudah masuk, lihat.");
  });
  test("nothing else is touched", () => {
    const text = "Versi 3.28.1 siap. Ada `r-x` dan T-606, commit 4c81b534, kata \"r-ready\" dan r-1.";
    expect(plainMarkers(text, "en")).toBe(text);
    expect(plainMarkers("tanpa penanda", "id")).toBe("tanpa penanda");
  });
  test("the language is guessed from the text when not given", () => {
    expect(plainLang("Ini sudah selesai")).toBe("id");
    expect(plainMarkers("Ini sudah selesai [unverified r-a14ba54f]")).toContain("belum dicek ulang");
    expect(plainMarkers("It is done [unverified r-a14ba54f]")).toContain("not double-checked yet");
  });
  test("the note goes at the end of its sentence, before the full stop", () => {
    expect(plainMarkers("Selesai, hasilnya sudah dicek. [unverified r-a14ba54f] Lihat.", "id")).toBe("Selesai, hasilnya sudah dicek (belum dicek ulang). Lihat.");
    expect(plainMarkers("[unverified r-a14ba54f] first", "en")).toBe("(not double-checked yet) first");
  });
  test("a marker with several ids becomes one note; an id-only code span goes whole", () => {
    expect(plainMarkers("Done [unverified r-1234abcd, r-5678efab].", "en")).toBe("Done (not double-checked yet).");
    expect(plainMarkers("Kode `r-1234abcd` di sini", "id")).toBe("Kode di sini");
    expect(plainMarkers("Done. [UNVERIFIED R-1234ABCD]", "en")).toBe("Done (not double-checked yet).");
  });
  test("the original keeps the literal marker the verify gate reads", () => {
    const original = "ok [unverified r-a14ba54f]";
    plainMarkers(original, "en");
    expect([...original.matchAll(UNVERIFIED_RE)][0]?.[1]).toBe("r-a14ba54f");
  });
});

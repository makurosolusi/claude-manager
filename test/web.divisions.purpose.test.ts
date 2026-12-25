import { afterEach, describe, expect, test } from "bun:test";
import { DIVISION_TEMPLATES } from "../src/divisions/divisions.templates.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { PURPOSE_SAY, purposeText } from "../src/web/lib/divisions.purpose.ts";

afterEach(() => setCurrentLang("en"));

describe("built-in division purposes", () => {
  test("the English side is the server's text, for every template and Default", async () => {
    const en: Record<string, string> = PURPOSE_SAY("en");
    for (const t of DIVISION_TEMPLATES) expect(en[t.id]).toBe(t.purpose);
    expect(await Bun.file(new URL("../src/server/divisions.api.ts", import.meta.url)).text()).toContain(`purpose: "${en.default}"`);
  });

  test("Indonesian for a built-in text, by id or by the template it was made from", () => {
    setCurrentLang("id");
    expect(purposeText({ id: "default", template: null, purpose: PURPOSE_SAY("en").default })).toBe(PURPOSE_SAY("id").default);
    expect(purposeText({ id: "tim-docs", template: "docs", purpose: PURPOSE_SAY("en").docs })).toBe(PURPOSE_SAY("id").docs);
    expect(purposeText({ id: "backend", purpose: PURPOSE_SAY("en").backend })).toBe(PURPOSE_SAY("id").backend);
  });

  test("an edited, own or empty text is shown as written", () => {
    setCurrentLang("id");
    expect(purposeText({ id: "docs", template: "docs", purpose: "Our handbook." })).toBe("Our handbook.");
    expect(purposeText({ id: "mine", template: null, purpose: "Mine." })).toBe("Mine.");
    expect(purposeText({ id: "docs", purpose: "" })).toBe("");
  });

  test("English stays English", () => {
    expect(purposeText({ id: "docs", purpose: PURPOSE_SAY("en").docs })).toBe(PURPOSE_SAY("en").docs);
  });
});

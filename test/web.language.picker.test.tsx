import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { filterOptions } from "../src/web/components/job.picker.tsx";
import { LanguagePicker, languageOptions } from "../src/web/components/language.picker.tsx";
import { GenericSettingRow } from "../src/web/components/settings.generic.tsx";
import { languageNotes, LanguageRow } from "../src/web/components/voice.step.use.tsx";
import { languageLabel, languageName, languageOf, languages } from "../src/web/lib/languages.ts";
import type { ConfigRowView } from "../src/web/lib/settings.client.ts";
import { ENTRIES } from "../src/web/lib/settings.registry.ts";
import type { ModelsAnswer } from "../src/web/lib/speech.models.client.ts";
import { OPENAI_TTS, ROUTER_TTS, speakAnswer } from "./fixtures/speech/voice.page.fixture.ts";

// A language is picked from one list by name (T-1000), for the voice and for what managers write in; the code is what is saved.

const noop = () => {};

describe("the list", () => {
  test("languages by name with their own name beside it, each once, sorted", () => {
    const label = (code: string) => languageLabel(languages().find((l) => l.code === code)!);
    expect([label("id"), label("ja"), label("en"), label("jv")]).toEqual(["Indonesian · Bahasa Indonesia", "Japanese · 日本語", "English", "Javanese · Jawa"]);
    const codes = languages().map((l) => l.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).not.toContain("in"); // the old code of Indonesian
    expect(languages().map((l) => l.name)).toEqual(languages().map((l) => l.name).sort((a, b) => a.localeCompare(b)));
  });

  test("a saved free value shows as its language, or as itself, and is found by any of its names", () => {
    expect(["Indonesian", "Bahasa Indonesia", "ID", " indonesia ", "Bahasa Jawa", "Jepang", "Español"].map((v) => languageOf(v)?.code)).toEqual(["id", "id", "id", "id", "jv", "ja", "es"]);
    expect([languageOf("Klingon speak"), languageOf(null), languageOf("pt-BR")]).toEqual([null, null, null]);
    expect([languageName("Klingon speak"), languageName("pt-BR"), languageName("Bahasa Jawa")]).toEqual(["Klingon speak", "Brazilian Portuguese", "Javanese"]);
    const all = languageOptions("None", null);
    for (const q of ["jepang", "日本", "japan", "ja"]) expect(filterOptions(all, q).map((o) => o.value)).toContain("ja");
  });

  test("the entry for none is first, then an unknown saved value, then the model's languages, then the rest", () => {
    const o = languageOptions("Follow my messages", "Klingon speak", { title: "MAI speaks", codes: ["id", "en"] });
    expect(o.slice(0, 5).map((x) => [x.value, x.label, x.group])).toEqual([
      ["", "Follow my messages", undefined], ["Klingon speak", "Klingon speak", undefined], ["en", "English", "MAI speaks"], ["id", "Indonesian · Bahasa Indonesia", "MAI speaks"], ["ab", "Abkhazian", "Other languages"],
    ]);
    expect(o.filter((x) => x.value === "id")).toHaveLength(1);
    expect(languageOptions("None", "Indonesian").map((x) => x.value)).not.toContain("Indonesian");
  });

  test("closed it is a labelled 44 px button showing the language, not the code; off when it can't be changed", () => {
    const html = renderToStaticMarkup(<LanguagePicker label="Language" none="None" saved="ja" onPick={noop} />);
    expect(html).toContain("Japanese · 日本語");
    expect(html).toContain("min-h-11");
    expect(html).toContain('aria-haspopup="listbox"');
    expect(renderToStaticMarkup(<LanguagePicker label="Language" none="None" saved={null} disabled onPick={noop} />)).toContain("<fieldset disabled");
  });
});

describe("Settings › General › Managers write to me in", () => {
  const row = (value: string | null): ConfigRowView => ({ key: "ownerLanguage", value, default: null, type: "text", allowed: "", summary: "", applies: "now", nullable: true, ownerOnly: true });
  const show = (value: string | null, write = true) => renderToStaticMarkup(<GenericSettingRow entry={ENTRIES.find((e) => e.id === "ownerLanguage")!} row={row(value)} etag="1" write={write} onSaved={noop} />);
  test("the same list instead of a text field; a value typed earlier shows as its language or as itself", () => {
    expect(show(null)).toContain("Follow my messages</span>");
    expect(show("Indonesian")).toContain("Indonesian · Bahasa Indonesia");
    expect(show("Bahasa Jawa")).toContain("Javanese · Jawa");
    expect(show("Klingon speak")).toContain("Klingon speak");
    expect(show("id")).not.toContain("<input");
    expect(show("id", false)).toContain("<fieldset disabled");
  });
});

describe("Settings › Voice › step 3 › Language", () => {
  const router = speakAnswer("openrouter");
  const show = (lang: string | null | undefined, owner: string | null | undefined, models: ModelsAnswer | undefined = router) => renderToStaticMarkup(<LanguageRow lang={lang} owner={owner} models={models} disabled={false} onLang={noop} />);
  const closed = (html: string) => html.slice(0, html.indexOf("</summary>"));

  test("the first entry names what managers write in, with a way to change that", () => {
    const html = show(null, "Indonesian");
    expect(closed(html)).toContain("Same as managers (Indonesian)");
    expect(html).toMatch(/Managers write to you in Indonesian\..*href="#\/settings\/general\?focus=ownerLanguage"[^>]*>Change</s);
    expect(closed(show(null, null))).toContain("Same as managers (follows your messages)");
    expect(closed(show("ja", "id"))).toContain("Japanese");
    expect(html).not.toContain("Language code");
    expect(closed(show(undefined, undefined))).toContain("Loading…");
  });

  test("a language other than the managers' is said quietly; one the voice doesn't speak is a warning on the closed line", () => {
    expect(show("en", "Indonesian")).toContain("Your managers write in Indonesian; this voice will read it as English.");
    expect(languageNotes("id", "Bahasa Indonesia", undefined)).toEqual({ quiet: null, warn: null });
    expect(languageNotes("ja", null, undefined)).toEqual({ quiet: null, warn: null });
    expect(languageNotes(null, "ja", undefined).quiet).toBe("The voice doesn't take Japanese from your managers by itself. Choose it here to have their words read as Japanese.");
    expect(closed(show("ja", "id"))).toContain("speaks Indonesian, not Japanese. Choose another one under Text to speech."); // the voice in use is tagged Indonesian
    const listed = { ...speakAnswer("openai"), models: [{ ...OPENAI_TTS, languages: ["id", "en"] }] };
    expect(languageNotes("ja", "id", listed).warn).toBe(`${OPENAI_TTS.name} doesn't list Japanese, so it may read it badly. Choose another voice under Text to speech.`);
    expect(languageNotes("id", "id", listed).warn).toBeNull();
    const unknown = { ...speakAnswer("openai"), models: [{ ...OPENAI_TTS, languages: null }] };
    expect(languageNotes("ja", "id", unknown).warn).toBeNull(); // not known: nothing is claimed
    expect(ROUTER_TTS.voices.some((v) => v.lang === "id")).toBe(true);
  });
});

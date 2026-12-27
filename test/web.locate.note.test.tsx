import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { LocateNote } from "../src/web/components/workspace.active.tsx";

afterEach(() => setCurrentLang("en"));
const noop = () => {};

test("the note is closed by an X that says what it closes, at the end of the line, with a finger-sized area", () => {
  for (const [lang, name] of [["en", "Dismiss this note"], ["id", "Tutup pesan ini"]] as const) {
    setCurrentLang(lang);
    const html = renderToStaticMarkup(<LocateNote note={null} back={noop} onClose={noop} />);
    const close = html.match(/<button[^>]*aria-label="[^"]*"[^>]*>.*?<\/button>/)![0];
    expect(close).toContain(`aria-label="${name}"`);
    expect(close).toContain(`title="${name}"`);
    expect(close).toContain("max-sm:after:absolute");
    expect(close).toContain("<svg");
    expect(html.indexOf(close)).toBeGreaterThan(html.indexOf("</p>"));
  }
});

test("a note alone has no way back", () => {
  const html = renderToStaticMarkup(<LocateNote note="Could not find it." back={null} onClose={noop} />);
  expect(html).toContain("Could not find it.");
  expect(html).not.toContain("Back to where you were");
});

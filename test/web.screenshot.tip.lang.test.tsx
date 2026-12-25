// T-1406 trial: in Indonesian the camera button's tooltip still carries the English "on Mac" from the shortcut label.
import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ScreenshotButton } from "../src/web/components/screenshot.button.tsx";

afterEach(() => setCurrentLang("en"));

test("the camera tooltip has no English words in Indonesian", () => {
  setCurrentLang("id");
  const html = renderToStaticMarkup(<ScreenshotButton onImage={() => {}} />);
  expect(html).toContain("Tangkapan layar (");
  expect(html).not.toContain(" on Mac");
});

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

test.each([["MacIntel", "⌘⇧S"], ["Win32", "Ctrl+Shift+S"], ["Linux x86_64", "Ctrl+Shift+S"]])("on %s the tooltip names only %s", (platform, keys) => {
  const was = Object.getOwnPropertyDescriptor(navigator, "platform");
  Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
  try {
    expect(renderToStaticMarkup(<ScreenshotButton onImage={() => {}} />)).toContain(`Screenshot (${keys})`);
  } finally {
    if (was) Object.defineProperty(navigator, "platform", was);
    else delete (navigator as { platform?: string }).platform;
  }
});

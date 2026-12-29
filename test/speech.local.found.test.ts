import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HerePanel } from "../src/web/components/speech.here.tsx";
import { hereView, KEYLESS, LISTEN_BYTES, ready, SPEAK_BYTES } from "./fixtures/speech/here.fixture.ts";

// Found by QA (T-2258): a saved first choice that has no key leaves no way to switch to this computer in step 1.
test("a saved service without a key: step 1 still offers Use this computer", () => {
  const view = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES), KEYLESS, "openrouter");
  const p = view.providers.find((x) => x.id === "local")!;
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(HerePanel, { p, view, now: 0, disabled: false, checking: false, onView: noop, onConfig: noop, onReload: noop }));
  expect(html).toContain("Use this computer</button>");
});

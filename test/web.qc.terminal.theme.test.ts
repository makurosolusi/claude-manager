import { describe, expect, test } from "bun:test";

// T-390 visual QC (390px, theme "System"): with a terminal open, the OS colour scheme flipped dark -> light and the page went
// light while the terminal stayed black (qc-shots-2/07-chip-390-light.png, 07-agentlog-390-light.png). In System mode the
// <html> element gets no class or data-theme (it is empty in both schemes), so the MutationObserver in workspace.shell.tsx
// (attributeFilter data-theme/class) never fires and `themeFromTokens()` is not read again. Choosing Light by hand works,
// because that sets the class. manager.session.terminal.ts:80 already does the right thing (the second case passes);
// workspace.shell.tsx:70-72 lacks it (the first case fails on purpose). A fix also listens to matchMedia("(prefers-color-scheme: dark)") "change" and re-themes.
// Source-level pin: the component files have no layout to render in this runner.

const FILES = ["src/web/components/workspace.shell.view.tsx", "src/web/components/manager.session.terminal.ts"];

describe("Terminal colours follow the system colour scheme", () => {
  for (const file of FILES) {
    test(`${file} re-themes when prefers-color-scheme changes`, async () => {
      const src = await Bun.file(new URL(`../${file}`, import.meta.url)).text();
      expect(src).toMatch(/matchMedia\(\s*["'`]\(prefers-color-scheme: dark\)["'`]\s*\)/);
    });
  }
});

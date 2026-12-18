import { describe, expect, test } from "bun:test";
import { MENU_COLORS, menuCssVars, menuThemeColors } from "../src/web/lib/workspace.monaco.menu.ts";

const OPAQUE_HEX = /^#[0-9a-f]{6}$/i; // six digits: no alpha channel, so the code can never show through

describe("workspace editor context menu colours", () => {
  for (const mode of ["dark", "light"] as const) {
    test(`${mode}: theme defines opaque background, foreground, border and selection`, () => {
      const colors = menuThemeColors(MENU_COLORS[mode]);
      for (const key of ["menu.background", "menu.foreground", "menu.border", "menu.selectionBackground", "menu.selectionForeground"]) {
        expect(colors[key]).toMatch(OPAQUE_HEX);
      }
      expect(colors["menu.background"]).not.toBe(colors["menu.selectionBackground"]);
      expect(colors["menu.background"]).not.toBe(colors["menu.foreground"]);
    });

    test(`${mode}: the same colours become the --vscode-menu-* variables Monaco's menu reads`, () => {
      const vars = menuCssVars(MENU_COLORS[mode]);
      expect(vars["--vscode-menu-background"]).toBe(MENU_COLORS[mode].background);
      expect(vars["--vscode-menu-selectionBackground"]).toBe(MENU_COLORS[mode].selectionBackground);
      expect(vars["--vscode-menu-foreground"]).toBe(MENU_COLORS[mode].foreground);
      expect(vars["--vscode-shadow-lg"]).toBeTruthy();
    });
  }

  test("dark and light differ", () => {
    expect(MENU_COLORS.dark.background).not.toBe(MENU_COLORS.light.background);
  });
});

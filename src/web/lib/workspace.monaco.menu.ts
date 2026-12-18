// Colours of the editor's right-click menu. Monaco defines its `--vscode-*` colour variables only on `.monaco-editor`, but with
// `fixedOverflowWidgets` it opens the menu (in its own shadow root) under the page's body, outside that element, so the menu
// background resolved to nothing and the code showed through. The same values go into the Monaco themes (so a menu opened
// inside the editor matches) and onto `<html>`, from where custom properties reach the shadow root.
export interface MenuColors { background: string; foreground: string; border: string; selectionBackground: string; selectionForeground: string; separator: string }

export const MENU_COLORS: Record<"dark" | "light", MenuColors> = {
  dark: { background: "#252526", foreground: "#cccccc", border: "#454545", selectionBackground: "#04395e", selectionForeground: "#ffffff", separator: "#454545" },
  light: { background: "#ffffff", foreground: "#3b3b3b", border: "#c8c8c8", selectionBackground: "#d6ebff", selectionForeground: "#1b1b1b", separator: "#d4d4d4" },
};

/** The `colors` entry of a Monaco theme for the menu. */
export function menuThemeColors(c: MenuColors): Record<string, string> {
  return { "menu.background": c.background, "menu.foreground": c.foreground, "menu.border": c.border, "menu.selectionBackground": c.selectionBackground, "menu.selectionForeground": c.selectionForeground, "menu.separatorBackground": c.separator };
}

/** The same colours as CSS custom properties (what Monaco's menu stylesheet reads), keyed by property name. */
export function menuCssVars(c: MenuColors): Record<string, string> {
  const vars = Object.entries(menuThemeColors(c)).map(([k, v]) => [`--vscode-${k.replace(".", "-")}`, v]);
  return Object.fromEntries([...vars, ["--vscode-shadow-lg", "0 4px 14px rgba(0, 0, 0, 0.35)"]]);
}

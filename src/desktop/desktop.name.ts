/** What people and agents read as the name of this feature, in every language; ids, routes and commands stay `desktop`. */
export const DESKTOP_NAME = "Hands-free";
/** The plain words beside the name; the tab title must hold them: desktop.gate.ts (isOwnPage) and native/desktop/Tree.swift (isNever) know our page by "mouse", "keyboard" and "claude-manager". */
export const DESKTOP_WORDS = { en: "mouse & keyboard", id: "mouse dan keyboard" } as const;

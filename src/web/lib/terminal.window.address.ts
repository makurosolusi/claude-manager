// The address of a terminal's own browser window. Alone in this file and without imports: main.tsx reads it before anything else is loaded.

/** Which terminal the window shows: the project's id and the shell's. */
export interface TerminalAddress { root: string; shell: string }

/** The address of a window with that terminal alone. */
export const terminalWindowHref = ({ root, shell }: TerminalAddress): string => `#/terminal?${new URLSearchParams({ root, shell, pop: "1" })}`;

/** True for the window's address, also one that names no terminal: the app has no page there. */
export const isTerminalWindow = (hash: string): boolean => /^#\/terminal(\?|$)/.test(hash);

/** The terminal the address names, or null when a part is missing. */
export function readTerminalAddress(hash: string): TerminalAddress | null {
  if (!isTerminalWindow(hash)) return null;
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  const [root, shell] = [params.get("root"), params.get("shell")];
  return root && shell ? { root, shell } : null;
}

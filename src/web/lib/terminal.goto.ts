// "Show me this terminal": what the widget asks and the page with the terminal panel answers.
const listeners = new Set<(shell: string | null) => void>();

/** A terminal panel can be opened from this page; `cb` runs when somebody asks for a terminal (null: any). */
export function onTerminalShow(cb: (shell: string | null) => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** False when nobody listens, so the caller has to navigate itself. */
export function goToTerminal(shell: string | null): boolean {
  listeners.forEach((cb) => cb(shell));
  return listeners.size > 0;
}

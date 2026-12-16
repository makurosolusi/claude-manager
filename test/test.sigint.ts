/** The SIGINT handlers registered right now; pass them to `stopAddedSigint` later. */
export const sigintHandlers = (): Function[] => process.listeners("SIGINT");

/**
 * Runs, and removes, only the SIGINT handlers added since `before` (a dashboard's Ctrl+C handler). `process.emit("SIGINT")`
 * would also run bun test's own SIGINT handler, which ends the whole run with exit 130 and no test count.
 */
export function stopAddedSigint(before: Function[]): void {
  for (const l of process.listeners("SIGINT").filter((l) => !before.includes(l))) {
    process.removeListener("SIGINT", l);
    (l as (signal: string) => void)("SIGINT");
  }
}

/** Calls, without removing them, only the `signal` handlers added since `before` (same reason as above). */
export function callAddedSignal(signal: NodeJS.Signals, before: Function[]): void {
  for (const l of process.listeners(signal).filter((l) => !before.includes(l))) (l as (signal: string) => void)(signal);
}

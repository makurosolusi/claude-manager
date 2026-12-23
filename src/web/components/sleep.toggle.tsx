/** Why the sleep controls are off, or null: a read-only dashboard cannot write, and a managed-settings blocker stops sleep from working. */
export const sleepOffReason = (writable: boolean | null, blocker: string | null): string | null =>
  writable === false ? "This dashboard is read-only. Run: claude-manager sleep" : blocker;

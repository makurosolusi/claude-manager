/** Where this dashboard is opened from; stub until G1 reads /api/session (local null = not loaded yet, home = laptop port to link back to). */
export function useDashboardPlace(): { local: boolean | null; tunnel: boolean; home: number | null } {
  return { local: null, tunnel: false, home: null };
}

/** Whether `e` is the local-only refusal (403 code "local-only"); stub until G1 returns true for it. */
export function isLocalOnly(_e: unknown): boolean {
  return false;
}

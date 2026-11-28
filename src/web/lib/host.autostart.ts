/**
 * Whether the Managers page may restart a down host on its own: only when the last known list had a manager (so something
 * was running and is now lost) and the owner did not stop the host on purpose. Visiting with no managers must never spawn the host.
 */
export const shouldAutoStart = (s: { hostDown: boolean; canWrite: boolean; autoTried: boolean; managerCount: number; stoppedByOwner?: boolean }): boolean =>
  s.hostDown && s.canWrite && !s.autoTried && s.managerCount > 0 && !s.stoppedByOwner;

/** An explicit user action on a down host: start it first, and only run `fn` when that worked. */
export async function startHostThen(hostDown: boolean, start: () => Promise<boolean>, fn: () => void): Promise<void> {
  if (hostDown && !(await start())) return;
  fn();
}

import type { Overlay } from "../../policy/policy.overlays.ts";

type ManagerOverlay = Overlay & { managerId?: string };
/** Temporary permissions this manager gave: tagged with its id, or recorded `by` it (full id, or the short id the log keeps). */
export const overlaysOf = (overlays: readonly Overlay[], managerId: string): Overlay[] =>
  overlays.filter((o) => {
    const by = o.by.startsWith("manager:") ? o.by.slice("manager:".length) : null;
    return (o as ManagerOverlay).managerId === managerId || (by !== null && by.length >= 8 && managerId.startsWith(by));
  });

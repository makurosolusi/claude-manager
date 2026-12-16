/** Env switch that turns a Bun version mismatch from a hard stop into a warning. */
export const ALLOW_BUN_MISMATCH_ENV = "CM_ALLOW_BUN_MISMATCH";

export type BunPinVerdict = { ok: true; warning?: string } | { ok: false; message: string };

/** The Bun version package.json pins in `packageManager` ("bun@X.Y.Z"), or null when absent or not Bun. */
export function pinnedBunVersion(packageManager: unknown): string | null {
  return typeof packageManager === "string" ? (/^bun@(\d+\.\d+\.\d+\S*)$/.exec(packageManager)?.[1] ?? null) : null;
}

/** Whether the running Bun is the pinned one; a mismatch is a hard stop unless `allow` (CM_ALLOW_BUN_MISMATCH=1) makes it a warning. */
export function checkBunPin(s: { pinned: string | null; running: string; allow: boolean }): BunPinVerdict {
  if (!s.pinned || s.pinned === s.running) return { ok: true };
  const base = `Tests need Bun ${s.pinned} (package.json); this is Bun ${s.running}.`;
  if (s.allow) return { ok: true, warning: `${base} Continuing because ${ALLOW_BUN_MISMATCH_ENV}=1.` };
  return { ok: false, message: `${base} Use the pinned Bun (see packageManager in package.json) or run \`bun upgrade\`; set ${ALLOW_BUN_MISMATCH_ENV}=1 to run anyway.` };
}

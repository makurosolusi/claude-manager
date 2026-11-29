import { loadConfig, type Config } from "../config/config.store.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { finalizeExpiredTemporary } from "../policy/policy.service.ts";

/**
 * Reverts temporary policy cells whose `until` has passed through `applyPolicy`, so config.json and the snapshot drop
 * the temporary value (the hook already falls back at decide time). Same rules as the sleep tick: skipped read-only and
 * without the hook opt-in; never throws, a failure comes back as a sync warning.
 */
export async function finalizeTemporaryTick(readOnly: boolean, now: Date = new Date(), load: () => Promise<Partial<Config>> = loadConfig): Promise<string | null> {
  if (readOnly || !canApplyHook()) return null;
  try {
    const list = (await load()).policy?.temporary ?? [];
    const expired = list.filter((t) => Date.parse(t.until) <= now.getTime());
    if (!expired.length) return null;
    await applyPolicy((c) => finalizeExpiredTemporary(c, now), { now });
    console.log(`dashboard: ${expired.length} temporary policy cell(s) expired; reverted`);
    return null;
  } catch (err) {
    return `revert temporary policy: ${(err as Error).message}`;
  }
}

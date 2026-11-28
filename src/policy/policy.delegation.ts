import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { SESSION_ID_RE } from "./policy.agents.ts";
import { BYPASS_CAP, GRANT_TTL_MAX_MIN, grantScope } from "./policy.grants.ts";
import { CAPABILITIES, isCapability } from "./policy.presets.ts";
import type { Capability, DelegateScope, DelegationConfig, PolicyConfig } from "./policy.types.ts";

// `policy.delegation` (v0.7.0): what the owner lets managers grant their workers.

/** Capabilities a manager may grant by default: everything except `push` (owner-only; bypass-only, see policy.grants.ts). */
export const DEFAULT_DELEGATE_CAPS: readonly Capability[] = ["read", "edit", "test", "shell", "web", "mcp", "git", "agents"];
export const DEFAULT_MAX_TTL_MIN = 720;
export const DEFAULT_DELEGATION: Readonly<DelegationConfig> = { enabled: true, caps: [...DEFAULT_DELEGATE_CAPS], maxTtlMin: DEFAULT_MAX_TTL_MIN };
const DELEGATION_KEYS = new Set(["enabled", "caps", "maxTtlMin", "managers"]);
const MANAGERS_MAX = 64;

/** `policy.delegation` with every missing field (or the whole key) read as its DEFAULT_DELEGATION value. */
export function delegationOf(policy: PolicyConfig | undefined): DelegationConfig {
  const d = policy?.delegation ?? {};
  const out: DelegationConfig = {
    enabled: d.enabled ?? DEFAULT_DELEGATION.enabled,
    caps: [...(d.caps ?? DEFAULT_DELEGATION.caps)],
    maxTtlMin: d.maxTtlMin ?? DEFAULT_DELEGATION.maxTtlMin,
  };
  if (d.managers) out.managers = structuredClone(d.managers);
  return out;
}

/** The snapshot `delegate` scope compiled from config. */
export function delegateScope(policy: PolicyConfig | undefined): DelegateScope {
  const { enabled, caps, managers, maxTtlMin } = delegationOf(policy);
  return managers ? { enabled, caps, managers, maxTtlMin } : { enabled, caps, maxTtlMin };
}

/** Capabilities `managerId` may grant now (outside bypass): none when delegation is off, else caps ∩ its managers entry. */
export const delegatedCaps = (config: Config, managerId: string): Capability[] =>
  grantScope(delegateScope(config.policy), managerId, false);

function assertCaps(v: unknown, field: string): asserts v is Capability[] {
  if (!Array.isArray(v)) throw new CliError(`${field}: expected a list of capabilities`);
  for (const c of v) {
    if (!isCapability(c)) throw new CliError(`${field}: unknown capability "${String(c)}". Known: ${CAPABILITIES.join(", ")}`);
    if (c === BYPASS_CAP) throw new CliError(`${field}: push is owner-only; managers may grant it only in bypassPermissions mode, without listing it`);
  }
  if (new Set(v).size !== v.length) throw new CliError(`${field}: a capability is listed twice`);
}

/** Throws a 400 CliError unless `v` is a valid (possibly partial) `policy.delegation` value. */
export function assertDelegation(v: unknown): asserts v is Partial<DelegationConfig> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new CliError("policy.delegation: expected an object");
  const d = v as Record<string, unknown>;
  const unknown = Object.keys(d).filter((k) => !DELEGATION_KEYS.has(k));
  if (unknown.length) throw new CliError(`policy.delegation: unknown field "${unknown[0]}"`);
  if (d.enabled !== undefined && typeof d.enabled !== "boolean") throw new CliError("policy.delegation.enabled: expected true or false");
  if (d.caps !== undefined) assertCaps(d.caps, "policy.delegation.caps");
  if (d.maxTtlMin !== undefined) {
    const n = d.maxTtlMin;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > GRANT_TTL_MAX_MIN) {
      throw new CliError(`policy.delegation.maxTtlMin: expected whole minutes from 1 to ${GRANT_TTL_MAX_MIN}`);
    }
  }
  if (d.managers === undefined) return;
  if (!d.managers || typeof d.managers !== "object" || Array.isArray(d.managers)) throw new CliError("policy.delegation.managers: expected an object");
  const entries = Object.entries(d.managers);
  if (entries.length > MANAGERS_MAX) throw new CliError(`policy.delegation.managers: at most ${MANAGERS_MAX} managers`);
  for (const [id, caps] of entries) {
    if (!SESSION_ID_RE.test(id) || Object.hasOwn(Object.prototype, id)) throw new CliError(`policy.delegation.managers: bad manager id "${id}"`);
    assertCaps(caps, `policy.delegation.managers.${id}`);
  }
}

import { CliError } from "../cli.error.ts";
import { CAPABILITIES, isCapability } from "./policy.presets.ts";
import type { Capability, DelegationConfig, PolicyConfig } from "./policy.types.ts";

// `policy.delegation` (v2.0.0): what the owner lets managers grant their workers. Delegation transfers responsibility:
// a cap listed here is the manager's call, push, secrets, control and delete included once the owner adds them.

/** High-risk caps: left out of the default scope; the owner may add them. */
export const HIGH_RISK_CAPS: readonly Capability[] = ["push", "secrets", "control", "delete"];
export const DEFAULT_DELEGATE_CAPS: readonly Capability[] = CAPABILITIES.filter((c) => !HIGH_RISK_CAPS.includes(c));
export const DEFAULT_MAX_TTL_MIN = 720;
/** Validation bound for `maxTtlMin` (one day). */
export const MAX_TTL_MIN = 1440;
export const DEFAULT_DELEGATION: Readonly<DelegationConfig> = { caps: [...DEFAULT_DELEGATE_CAPS], maxTtlMin: DEFAULT_MAX_TTL_MIN };
const DELEGATION_KEYS = new Set(["caps", "maxTtlMin"]);

/** `policy.delegation` with every missing field (or the whole key) read as its DEFAULT_DELEGATION value. */
export function delegationOf(policy: Pick<PolicyConfig, "delegation"> | undefined): DelegationConfig {
  const d = policy?.delegation ?? {};
  return { caps: [...(d.caps ?? DEFAULT_DELEGATION.caps)], maxTtlMin: d.maxTtlMin ?? DEFAULT_DELEGATION.maxTtlMin };
}

/** Throws a 400 CliError unless `v` is a valid (possibly partial) `policy.delegation` value. */
export function assertDelegation(v: unknown): asserts v is Partial<DelegationConfig> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new CliError("policy.delegation: expected an object");
  const d = v as Record<string, unknown>;
  const unknown = Object.keys(d).find((k) => !DELEGATION_KEYS.has(k));
  if (unknown) throw new CliError(`policy.delegation: unknown field "${unknown}"`);
  if (d.caps !== undefined) {
    if (!Array.isArray(d.caps)) throw new CliError("policy.delegation.caps: expected a list of capabilities");
    const bad = d.caps.find((c) => !isCapability(c));
    if (bad !== undefined) throw new CliError(`policy.delegation.caps: unknown capability "${String(bad)}". Known: ${CAPABILITIES.join(", ")}`);
    if (new Set(d.caps).size !== d.caps.length) throw new CliError("policy.delegation.caps: a capability is listed twice");
  }
  const n = d.maxTtlMin;
  if (n !== undefined && (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_TTL_MIN)) {
    throw new CliError(`policy.delegation.maxTtlMin: expected whole minutes from 1 to ${MAX_TTL_MIN}`);
  }
}

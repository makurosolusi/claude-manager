// Signing and notarization for build:native, chosen from environment variables. Pure planning (no process is run here),
// so the choice is testable; scripts/build.native.ts runs the plans. No secret value is ever put in an error message.

/** How the notary service is told who we are; exactly one of these is used. */
export type NotaryAuth =
  | { kind: "profile"; profile: string; keychain?: string }
  | { kind: "apple-id"; appleId: string; teamId: string; password: string }
  | { kind: "api-key"; keyPath: string; keyId: string; issuer?: string };

export type Signing =
  | { mode: "adhoc" }
  | { mode: "developer-id"; identity: string; notary?: NotaryAuth };

type Env = Record<string, string | undefined>;
const val = (env: Env, name: string) => env[name]?.trim() || undefined;

/** Which variables are set, named so a missing one can be reported without its value. */
function missing(env: Env, names: string[]): string[] {
  return names.filter((n) => !val(env, n));
}

/**
 * Ad hoc unless CM_SIGN_IDENTITY is set. With it: Developer ID signing, plus notarization when one complete set of
 * credentials is present: CM_NOTARY_KEYCHAIN_PROFILE [+ CM_NOTARY_KEYCHAIN], or CM_APPLE_ID + CM_TEAM_ID + CM_APP_PASSWORD,
 * or CM_NOTARY_KEY_PATH + CM_NOTARY_KEY_ID [+ CM_NOTARY_ISSUER]. A half-set group or notary credentials without an identity throw.
 */
export function signingMode(env: Env = process.env): Signing {
  const identity = val(env, "CM_SIGN_IDENTITY");
  const profile = val(env, "CM_NOTARY_KEYCHAIN_PROFILE");
  const idGroup = ["CM_APPLE_ID", "CM_TEAM_ID", "CM_APP_PASSWORD"];
  const keyGroup = ["CM_NOTARY_KEY_PATH", "CM_NOTARY_KEY_ID"];
  const idSet = idGroup.filter((n) => val(env, n));
  const keySet = keyGroup.filter((n) => val(env, n));
  const anyNotary = !!profile || idSet.length > 0 || keySet.length > 0;
  if (!identity) {
    if (anyNotary) throw new Error("notarization variables are set but CM_SIGN_IDENTITY is not: notarizing needs a Developer ID signature");
    return { mode: "adhoc" };
  }
  const groups = [profile ? 1 : 0, idSet.length ? 1 : 0, keySet.length ? 1 : 0].reduce((a, b) => a + b, 0);
  if (groups > 1) throw new Error("set one notarization method only: CM_NOTARY_KEYCHAIN_PROFILE, or CM_APPLE_ID/CM_TEAM_ID/CM_APP_PASSWORD, or CM_NOTARY_KEY_PATH/CM_NOTARY_KEY_ID");
  if (profile) return { mode: "developer-id", identity, notary: { kind: "profile", profile, keychain: val(env, "CM_NOTARY_KEYCHAIN") } };
  if (idSet.length) {
    const gone = missing(env, idGroup);
    if (gone.length) throw new Error(`notarization with an Apple ID also needs: ${gone.join(", ")}`);
    return { mode: "developer-id", identity, notary: { kind: "apple-id", appleId: val(env, "CM_APPLE_ID")!, teamId: val(env, "CM_TEAM_ID")!, password: val(env, "CM_APP_PASSWORD")! } };
  }
  if (keySet.length) {
    const gone = missing(env, keyGroup);
    if (gone.length) throw new Error(`notarization with an API key also needs: ${gone.join(", ")}`);
    return { mode: "developer-id", identity, notary: { kind: "api-key", keyPath: val(env, "CM_NOTARY_KEY_PATH")!, keyId: val(env, "CM_NOTARY_KEY_ID")!, issuer: val(env, "CM_NOTARY_ISSUER") } };
  }
  return { mode: "developer-id", identity };
}

/** One line for the build log; never contains a credential. */
export function describeSigning(s: Signing): string {
  if (s.mode === "adhoc") return "signing: ad hoc (set CM_SIGN_IDENTITY for Developer ID, see docs/native.md)";
  return `signing: Developer ID, hardened runtime, ${s.notary ? `notarizing with ${s.notary.kind}` : "not notarized (no notary credentials set)"}`;
}

/** The files to sign, innermost first: the bundle is signed last so its seal covers them. */
export interface SignTargets { cli: string; exe: string; app: string; entitlements: string }

/** `codesign` commands for a build. Ad hoc keeps today's behaviour; Developer ID adds hardened runtime, a secure timestamp and entitlements. */
export function signPlan(s: Signing, t: SignTargets): string[][] {
  if (s.mode === "adhoc") return [t.cli, t.app].map((p) => ["codesign", "--force", "--sign", "-", p]);
  const base = ["codesign", "--force", "--options", "runtime", "--timestamp", "--sign", s.identity];
  return [[...base, "--entitlements", t.entitlements, t.cli], [...base, t.exe], [...base, t.app]];
}

/** `notarytool submit --wait` for `zip`, with the chosen credentials. */
export function notarizeCommand(auth: NotaryAuth, zip: string): string[] {
  const cmd = ["xcrun", "notarytool", "submit", zip, "--wait"];
  if (auth.kind === "profile") return [...cmd, "--keychain-profile", auth.profile, ...(auth.keychain ? ["--keychain", auth.keychain] : [])];
  if (auth.kind === "apple-id") return [...cmd, "--apple-id", auth.appleId, "--team-id", auth.teamId, "--password", auth.password];
  return [...cmd, "--key", auth.keyPath, "--key-id", auth.keyId, ...(auth.issuer ? ["--issuer", auth.issuer] : [])];
}

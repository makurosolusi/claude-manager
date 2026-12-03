import { describe, expect, test } from "bun:test";
import { describeSigning, notarizeCommand, signingMode, signPlan } from "../scripts/native.signing.ts";

const T = { cli: "/o/MacOS/claude-manager", exe: "/o/MacOS/App", app: "/o.app", entitlements: "/e.plist" };
// test-only values; never real credentials
const ID = { CM_SIGN_IDENTITY: "Developer ID Application: Test (TEAM123456)" };

describe("build:native signing mode from the environment", () => {
  test("no variables: ad hoc, signing the CLI then the bundle", () => {
    const s = signingMode({});
    expect(s).toEqual({ mode: "adhoc" });
    expect(signPlan(s, T)).toEqual([["codesign", "--force", "--sign", "-", T.cli], ["codesign", "--force", "--sign", "-", T.app]]);
    expect(describeSigning(s)).toContain("ad hoc");
  });

  test("an identity alone: Developer ID with hardened runtime, entitlements on the CLI, bundle last, no notarization", () => {
    const s = signingMode(ID);
    expect(s).toEqual({ mode: "developer-id", identity: ID.CM_SIGN_IDENTITY });
    const plan = signPlan(s, T);
    expect(plan.map((c) => c.at(-1))).toEqual([T.cli, T.exe, T.app]);
    for (const c of plan) expect(c).toContain("runtime");
    expect(plan[0]).toContain("--entitlements");
    expect(plan[1]).not.toContain("--entitlements");
    expect(describeSigning(s)).toContain("not notarized");
  });

  test("keychain profile, Apple ID and API key each pick their notarytool arguments", () => {
    const profile = signingMode({ ...ID, CM_NOTARY_KEYCHAIN_PROFILE: "cm", CM_NOTARY_KEYCHAIN: "/k.keychain-db" });
    expect(profile).toMatchObject({ notary: { kind: "profile", profile: "cm" } });
    expect(notarizeCommand((profile as any).notary, "/z.zip")).toEqual(["xcrun", "notarytool", "submit", "/z.zip", "--wait", "--keychain-profile", "cm", "--keychain", "/k.keychain-db"]);
    const apple = signingMode({ ...ID, CM_APPLE_ID: "a@example.com", CM_TEAM_ID: "TEAM123456", CM_APP_PASSWORD: "xxxx-xxxx" });
    expect(notarizeCommand((apple as any).notary, "/z.zip")).toEqual(["xcrun", "notarytool", "submit", "/z.zip", "--wait", "--apple-id", "a@example.com", "--team-id", "TEAM123456", "--password", "xxxx-xxxx"]);
    const key = signingMode({ ...ID, CM_NOTARY_KEY_PATH: "/AuthKey.p8", CM_NOTARY_KEY_ID: "KEYID", CM_NOTARY_ISSUER: "iss" });
    expect(notarizeCommand((key as any).notary, "/z.zip")).toEqual(["xcrun", "notarytool", "submit", "/z.zip", "--wait", "--key", "/AuthKey.p8", "--key-id", "KEYID", "--issuer", "iss"]);
    expect(describeSigning(apple)).toBe("signing: Developer ID, hardened runtime, notarizing with apple-id");
  });

  test("blank values count as unset; half-set groups and mixed methods throw, naming variables and never values", () => {
    expect(signingMode({ CM_SIGN_IDENTITY: "  ", CM_NOTARY_KEYCHAIN_PROFILE: "" })).toEqual({ mode: "adhoc" });
    expect(() => signingMode({ CM_NOTARY_KEYCHAIN_PROFILE: "cm" })).toThrow("CM_SIGN_IDENTITY");
    expect(() => signingMode({ ...ID, CM_APPLE_ID: "a@example.com", CM_APP_PASSWORD: "s3cret-pw" })).toThrow("CM_TEAM_ID");
    try {
      signingMode({ ...ID, CM_APPLE_ID: "a@example.com", CM_APP_PASSWORD: "s3cret-pw" });
    } catch (err) {
      expect((err as Error).message).not.toContain("s3cret-pw");
    }
    expect(() => signingMode({ ...ID, CM_NOTARY_KEY_PATH: "/k.p8" })).toThrow("CM_NOTARY_KEY_ID");
    expect(() => signingMode({ ...ID, CM_NOTARY_KEYCHAIN_PROFILE: "cm", CM_NOTARY_KEY_PATH: "/k", CM_NOTARY_KEY_ID: "i" })).toThrow("one notarization method");
  });
});

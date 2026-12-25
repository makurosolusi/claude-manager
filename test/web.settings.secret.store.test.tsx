import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { SecretStoreNote } from "../src/web/components/secret.store.note.tsx";

const FIX = 'security unlock-keychain "/Users/o/Library/Keychains/login.keychain-db"'; // test-only
const html = (store: Parameters<typeof SecretStoreNote>[0]["store"]) => renderToStaticMarkup(createElement(SecretStoreNote, { store }));

describe("Settings › secret store note", () => {
  test("the login keychain in use: one plain line, no warning", () => {
    const out = html({ store: "keychain", label: "the login keychain", reason: null, fix: null });
    expect(out).toContain("Secrets are saved in the login keychain.");
    expect(out).not.toContain("role=\"status\"");
  });

  test("the locked fallback: the file store, why, and the exact unlock command", () => {
    const out = html({ store: "file", label: "files under ~/.claude-manager/secrets (mode 600)", reason: "the login keychain is locked, so secrets are saved in the file store", fix: FIX });
    expect(out).toContain("role=\"status\"");
    expect(out).toContain("Secrets are saved in files under ~/.claude-manager/secrets (mode 600): the login keychain is locked, so secrets are saved in the file store. These files are not encrypted: any program running as your user can read them.");
    expect(out).toContain("security unlock-keychain &quot;/Users/o/Library/Keychains/login.keychain-db&quot;");
    expect(out).not.toMatch(/SecKeychain|exit \d+/);
  });

  test("in Indonesian: the store, the host's reason and the warning", () => {
    setCurrentLang("id");
    try {
      const out = html({ store: "file", label: "files under ~/.claude-manager/secrets (mode 600)", reason: "the login keychain is locked, so secrets are saved in the file store", fix: FIX });
      expect(out).toContain("Secret disimpan di file di ~/.claude-manager/secrets (mode 600): keychain login terkunci. File ini tidak dienkripsi");
      expect(out).not.toContain("the login keychain is locked");
    } finally {
      setCurrentLang("en");
    }
  });

  test("an older host that sends no store shows nothing", () => {
    expect(html(undefined)).toBe("");
  });
});

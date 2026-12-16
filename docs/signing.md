# Code signing on macOS

macOS privacy controls (TCC: Full Disk Access, Files and Folders, Accessibility) remember a program by its *designated
requirement*, the rule its signature must meet. An ad hoc signature's requirement is its code hash (`cdhash`), which
changes with every build, so every update looked like a new program: grants were lost and the prompts came back. On a
headless Mac nobody can answer them.

claude-manager is a CLI; there is no Apple account and no notarization. Signing works in two layers.

## 1. Build: ad hoc with a stable identifier

`bun run build` (scripts/build.ts, scripts/sign.ts) signs every darwin binary it makes on a Mac with
`codesign --force --sign - --identifier com.makuro.claude-manager`, then checks that `codesign -dv` shows that identifier
and `codesign --verify --strict` passes; otherwise the build fails. Before this, Bun's linker signature named the program
`a.out`. Release binaries cross-compiled on Linux keep Bun's signature; layer 2 replaces it on the user's Mac.

The identifier alone does not keep grants: an ad hoc requirement is still `cdhash H"…"`.

## 2. Install and update: a per-machine local identity

After the download's SHA-256 check (`update`) or the copy (`install`), `src/install/sign.local.ts` re-signs the binary
with a self-signed code-signing certificate made once on this Mac. Its designated requirement is then

```
identifier "com.makuro.claude-manager" and certificate leaf = H"<this Mac's certificate hash>"
```

the same for every version installed on that Mac, so a grant given once applies to later versions.

- **Keychain:** a dedicated keychain, `~/.claude-manager/signing/local-signing.keychain-db`. Never the login keychain
  (locked over ssh). The private key exists only there; codesign may use it without a prompt (key partition list).
- **Password:** generated once and kept in the claude-manager secret store's file backend under the name
  `claude-manager-signing-keychain` (mode 600), so a headless `update` over ssh can unlock the keychain.
- **Record:** `~/.claude-manager/signing/identity.json` (certificate SHA-1, keychain path). Made once; reused while the
  keychain and password exist. If either is lost, a new identity is made, and grants must be given once more.
- **Search list:** codesign finds an identity only in a keychain on the user's search list, so the dedicated keychain is
  added just for the codesign call and removed right after.
- **Fallback:** if anything fails, the binary is signed ad hoc with the stable identifier, one warning line is printed,
  and the install or update goes on. Grants then do not survive the next update.

Check an installed binary:

```sh
codesign -dv ~/.claude-manager/bin/claude-manager      # Identifier=com.makuro.claude-manager
codesign -d -r- ~/.claude-manager/bin/claude-manager   # designated => identifier ... and certificate leaf = H"..."
```

## Granting Full Disk Access on a headless Mac

TCC asks a person to click: there is no command to grant it. Once, at setup, over screen sharing: System Settings ›
Privacy & Security › Full Disk Access, add `~/.claude-manager/bin/claude-manager` (Cmd-Shift-G to type the path) and
turn it on. With the local identity this grant persists across updates on that Mac. On managed Macs, an MDM PPPC
(Privacy Preferences Policy Control) profile can pre-grant it.

### Check that a grant survives an update (manual)

1. `codesign -d -r- ~/.claude-manager/bin/claude-manager` shows `certificate leaf = H"…"`; note the hash.
2. Grant Full Disk Access as above, then have claude-manager read a protected folder (for example a project under
   `~/Desktop` or `~/Documents`): no prompt, no "Operation not permitted".
3. `claude-manager update` (or `install` a newer build).
4. Step 1 shows the same hash, and step 2 still works without a prompt.

## Limits

- Grant persistence is inferred from the designated requirement staying equal across builds; it was not observed,
  because TCC needs a person to click Allow.
- The certificate is not trusted by the system (`CSSMERR_TP_NOT_TRUSTED`); codesign signs with it anyway, and
  `codesign --verify` passes. Gatekeeper does not apply: the binary is never downloaded by a browser.
- The keychain password sits next to the keychain under `~/.claude-manager`; anything running as this user can sign
  code as this identity and so inherit its grants.

# Design: share an agent as a single file (`.agent`)
Written 2026-12-07. Builds on PLAN/plan.agent-bundles.md (branch feat/market-bundles). Goal: the owner exports an agent, sends it any way (USB, AirDrop, email, Telegram, WhatsApp, Slack, cloud drive, download), and the receiver installs it by drag-drop, double-click (Mac app) or CLI (Windows too). Nothing runs at install time.

## Recommendation
- **One UTF-8 JSON file, `<name>.agent`**, with agent.md and the skill files embedded as text. No zip and no new dependency: bundles are text-only in v1 (PLAN/plan.agent-bundles.md), and JSON escaping keeps the content byte-exact even if a channel changes line endings or adds a BOM.
- **The file is recognised by its content** (`"format":"claude-manager/agent"`), never by its name. The extension only makes double-click work.
- **Signed (exported from a market version):** the file carries the market's signed manifest verbatim. If the receiver has that market added, install pre-fills the blob cache and runs the normal market hire (`planHire` → `marketHireBuild`). It is recorded as `source:"market"`, so later market updates and revocations work.
- **Unsigned (your own agent, or a plugin or file hire):** recorded as `source:"file"`, `ref:"agent-file:<name>"`, `version:<exportedAt>`, with the bundle in `origin.files` and the bytes in the blob cache, so `planBundles`, `isEdited`, keep/take and backups work unchanged. Labelled "Unverified: not reviewed by any market".

## File format (formatVersion 1)
```json
{ "format": "claude-manager/agent", "formatVersion": 1, "minClientVersion": "X.Y.Z",
  "exportedAt": "2026-12-07T10:00:00.000Z", "name": "screenshot",
  "agent": { "size": 5120, "sha256": "<hex>", "content": "---\nname: screenshot\n…" },
  "files": [ { "path": "SKILL.md", "size": 6100, "sha256": "<hex>", "mode": "0644", "content": "…" },
             { "path": "scripts/shot.mjs", "size": 46900, "sha256": "<hex>", "mode": "0755", "content": "…" } ],
  "market": { "url": "https://agents.example.com", "manifest": { "...SignedManifest exactly as served...": "" } } }
```
- **Allowed keys.** Exactly these top-level keys; `market` is optional and `files` may be `[]`. An unknown key is refused (fail closed).
- **Size and encoding.** The whole file is ≤ 4 MiB. A leading BOM is stripped. Written pretty-printed with 2 spaces and a trailing newline, so Quick Look and editors show it readably.
- **Integrity.** `sha256` and `size` are taken over the UTF-8 bytes of `content`. The `files` entries have the `BundleFile` shape (= `PublishFile` with `content`), so `assertBundle`, `assertTextContent`, `checkBundleFile`, `checkSkillRules` and `checkSkillName` run unchanged. Unsigned files get the same rules as the market (paths, caps, text only, forbidden SKILL.md keys, no inline shell).
- **Signature.** Only `market.manifest.signature` is checked, and only against the receiver's pinned key for the host of `market.url` (`resolveKey`, which follows rotations through the cached well-known). The manifest pins the agent sha256 and every file's path, sha256, size and mode, so the whole content is covered.
  - The install checks that `manifest.sha256`/`size` equal `agent`, and that `manifest.files` deep-equals `files` without `content`.
  - The JSON envelope (`name`, `exportedAt`) is not signed and is only informational.
  - There is no author-held key: self-made files are unverified, by design.
- **Version gate.** `formatVersion` ≠ 1 is refused with: "This agent file needs claude-manager ≥ {minClientVersion} (you have {v}). Run claude-manager update." An older client already fails closed: `hire x.agent` hits `readAgentFile`, which accepts only `.md` files in an "agents" folder (`src/agents/agents.upstream.ts:36`).

## Flows
- **CLI (macOS, Linux, Windows).**
  - `claude-manager hire <path>`: a path not ending in `.md` goes to the agent-file flow (content sniff). Existing flags are reused: `--as`, `--divisions`, `--yes`, `--accept-code`, `--keep|--take`, `--accept-new-tools` (`src/commands/market.command.ts:43-44`). New: `--allow-downgrade`. No `--file` flag is needed, because `hire` already takes paths.
  - `claude-manager export <name> [--out <path>]` writes `./<name>.agent`.
- **Dashboard.**
  - A window-level `drop` listener acts only when no other drop zone handled the event (`!e.defaultPrevented`) and exactly one file was dropped. It reads the file (refused over 4 MiB before reading) and opens the install dialog. The Workspace upload zones keep working because they call `preventDefault`.
  - The Agents page gets an "Install agent file…" button (`<input type=file>`, any name) and an Export item per agent. Export calls `GET /api/agents/:name/export` and saves the response as an `application/octet-stream` Blob with `a.download = "<name>.agent"` (same pattern as `src/web/lib/workspace.files.ts:73`). octet-stream stops browsers from adding `.json`.
- **macOS double-click.**
  - Info.plist: `UTExportedTypeDeclarations` declares `dev.makurosolusi.claude-manager.agent`, conforming to `public.json` and `public.data`, with tags extension `agent` and MIME `application/vnd.claude-manager.agent+json`. `CFBundleDocumentTypes` lists that type with role Viewer and `LSHandlerRank` Owner.
  - Result: Finder, Mail and AirDrop offer "Open with claude-manager", and Quick Look shows the JSON as text.
  - `application(_:open:)` reads at most 4 MiB, keeps `{name: basename, text}` in a pending queue and nudges the page. The page pulls with `{type:"takeAgentFiles"}` over the existing loopback-only bridge (`native/macos/WorkspaceBridge.swift`). No path crosses into the page.
  - On a cold start the page pulls the queue once on load.
- **Windows.** CLI and browser drag-drop only. No file association: there is no native app.

## Security
- Nothing runs at install. Every role goes through `mapUpstream`, which drops hooks, mcpServers, permissionMode and initialPrompt (`src/agents/agents.hire.ts:15`). Claude-manager Protection still gates every Bash call at run time.
- Every install shows a confirmation dialog with tools (risky ones in red), dropped keys and the file list. A file that contains code requires owner-only consent (`ownerOnly`, same as `marketHireBuild` at `src/market/market.hire.ts:80-81`).
- Unsigned code gets a red warning: "Contains code that runs on your machine. This file was not reviewed by any market."
- Signed files show "Signed by {market}, checked", plus a revocation check online, or the cached catalogue with the existing stale note when offline.
- **Export scrub.** The scrub step that publish already uses runs before writing: `scrubText` on agent.md and `scrubCode` on files (`src/market/market.publish.scrub.ts`). Any secret-like finding refuses the export with its file:line, so a token can't leak through a chat.
- **Quarantine.** Received documents keep `com.apple.quarantine`. Gatekeeper doesn't check non-executable documents. We neither depend on the flag nor clear it. Skill files we write are new files without the flag, so scripts run normally.

## Extension verdict (sources read 2026-12-07)
| Option | Claimed by | Double-click | Channels | Verdict |
|---|---|---|---|---|
| `.agent` | Forte Agent data files (Windows newsreader, no MIME); Humanloop `.agent` = YAML+JSX prompt files with no OS registration. No macOS system UTI or Windows default association found (search not exhaustive). | Exported UTI works | Not on Gmail's blocked list; Telegram/WhatsApp/Slack send any document | **Pick** |
| `.cmagent` | No claims found | Works | Same | Safe but obscure and longer |
| `.agent.json` | — | No: Launch Services matches the last extension only, and claiming `.json` would be wrong (from Launch Services behaviour, not checked in Apple docs) | Friendly, opens in editors | Reject |

- **Concept clash.** GitHub Copilot's `<name>.agent.md` is a different extension, so there is no OS conflict. The docs must say ".agent files are for claude-manager, not Copilot". A Humanloop `.agent` file dropped by mistake is refused: "This is not a claude-manager agent file."
- **Channel behaviour.**
  - Telegram warns only for risky extensions in its desktop client. It renamed only `.pyzw` (to `.untrusted`) after the 2024 zero-day.
  - WhatsApp documents allow up to 2 GB; its type list is undocumented.
  - Downloads may become `name (1).agent`, or `name.agent.txt` if an app appends an extension. The content sniff covers both on CLI and drag-drop.
- **USB.**
  - FAT and exFAT keep long names and case but compare without case, so the extension is matched case-insensitively (`.AGENT`).
  - Finder writes `._name.agent` AppleDouble files on these drives; they are binary and get refused as "not an agent file".
  - xattrs are lost on these drives, which doesn't matter because nothing depends on them.
- **Sources.**
  - https://www.file-extensions.org/extension/agent
  - https://humanloop.com/docs/reference/serialized-files
  - https://code.visualstudio.com/docs/copilot/customization/custom-agents
  - https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-custom-agents
  - https://support.google.com/mail/answer/6590
  - https://www.bleepingcomputer.com/news/security/telegram-fixes-windows-app-zero-day-used-to-launch-python-scripts/
  - https://faq.whatsapp.com/453914586839706/
  - https://office-watch.com/2023/whatsapp-send-any-document-file
  - https://developer.apple.com/documentation/uniformtypeidentifiers/defining-file-and-data-types-for-your-app
  - https://eclecticlight.co/2025/12/05/quarantine-macl-and-provenance-what-are-they-up-to/
  - https://eclecticlight.co/2019/10/24/airdrop-and-quarantine-flags/

## Versions and edge cases (one behaviour each; user message in quotes)
- **Newer file of an installed agent.** Always ask first, using the update dialog (prompt diff, changed files, tools added).
  - Code beyond `.md` changed: re-consent.
  - Local copy edited: keep/take, and take makes a backup first. Reuses `marketUpdateBuild` and `diffFiles`.
  - "Update screenshot from 3 Dec to 7 Dec?"
  - Signed files compare semver; unsigned files compare `exportedAt`.
- **Same content as installed.** No change. "screenshot is already installed (same content)."
- **Same version or same `exportedAt` but different content.** Refuse. "This file claims the version you have, but its content differs. Ask the sender for a new export, or install it under another name with --as."
- **Older than installed.** Only with `--allow-downgrade` or a ticked box. "This file is older than your copy. Install the older version?"
- **Same name, different origin** (market vs. file vs. your own vs. plugin). Never replaced. Offered as `-2` with `--as`. "Another agent named screenshot exists (your own). This one will be installed as screenshot-2."
- **Market install, then a signed file of the same id.** It is the same market ref: market rules apply (update, same or downgrade), and market updates keep flowing.
- **Unsigned file whose name matches a market install.** Different origin, so it becomes `-2`. Unverified never replaces verified.
- **File install, then the market version arrives.** Installed as `-2` with a hint: "fire the unverified copy to switch."
- **Auto-update.** Signed files become market installs and get the normal update notices; nothing is applied silently. Unsigned files have no update channel and get no "updates from" link (an unsigned link could point at any listing). Updates only come from opening a newer file.
- **Corrupt or truncated.** "The file is damaged or incomplete. Ask the sender to send it again." A sha mismatch adds: "damaged: {path} does not match its checksum".
- **Not our format** (wrong JSON, Humanloop, AppleDouble). "This is not a claude-manager agent file."
- **Over 4 MiB.** Refused before reading. "Agent files are at most 4 MiB."
- **Wrong or missing extension.** CLI and drag-drop install it anyway (content sniff). Only double-click needs `.agent`.
- **Agent in use by a running chat.** The config applies atomically and running chats keep the old prompt until the next spawn. On Windows a skill swap with open files fails; `swapIn` rolls back with "close chats using screenshot and try again".
- **Skill folder missing from the cache, or edited.** Existing `planBundles` behaviour. Only the hint text becomes source-neutral: "…or open its .agent file again."
- **Fire or uninstall.** The plain `fire` works. An edited skill folder is kept (`planRemoveBundle`); the cached blobs stay.

## Plan (files under /Users/bip/Documents/makuro-solusi/wt-market-bundles)
1. **New `src/agentfile/agentfile.parse.ts` (≤200 lines).**
   - `parseAgentFile(text): AgentFile` does the envelope, caps, shas and bundle and skill rules.
   - `AGENT_FILE_MAX_BYTES = 4 MiB`. Exports the `AgentFile` type.
2. **New `src/agentfile/agentfile.export.ts`.**
   - `exportAgentFile(config, name): {filename, text}`.
   - Own, plugin or file-hired agent: render with `renderRole` + `collectSkillFiles` (logic from `renderAgentDraft`, without the publishability check), then scrub.
   - Market agent: cached manifest (`readManifest`) + blobs, falling back to `fetchVerifiedVersion`; always the pristine market version.
3. **New `src/agentfile/agentfile.install.ts` (≤300 lines).**
   - `planAgentFile(text, opts)` classifies the file: market-hire, market-update, file-hire, file-update, same, downgrade or conflict, and returns the preview.
   - Signed path: `writeBlob` for every file, then `planHire` or `planUpdate`.
   - Unsigned path: `agentFileHireBuild`, which mirrors `marketHireBuild` with `source:"file"` (`originOf`, `addHiredRole`, `assignToDivisions`, `ownerOnly`), and the update path builds an `UpdatePlan` for `marketUpdateBuild`.
4. **`src/market/market.update.ts`.** In `marketUpdateBuild`, replace `requireMarketRole` with a check that `origin.ref === plan.install.ref` (source-agnostic), and add an `allowDowngrade` guard in `planUpdate`.
5. **`src/market/market.verify.ts`.** Widen the `manifest` parameter of `checkSkillRules`, `checkSkillName` and `checkBundleBytes` to `Pick<SignedManifest,"id"|"version">`, which is all they read.
6. **`src/agents/agents.upstream.ts`.** Skip `agent-file:` refs in `upstreamStates` and `readUpstream`, like market refs.
7. **`src/config/config.store.ts`.** Doc comment only: `files` and `version` also apply to `agent-file:` origins.
8. **`src/install/install.bundles.ts:65`.** Source-neutral hint text.
9. **CLI.**
   - `src/commands/hire.command.ts`: dispatch non-`.md` paths to the agent-file flow.
   - New `src/commands/hire.file.ts`: prompts and flags.
   - New `src/commands/export.command.ts`.
   - `src/commands/commands.registry.ts`: register export.
10. **Server.**
    - New `src/server/agentfile.api.ts`: `POST /api/agent-file/install {text, dryRun?, name?, divisions?, acceptCode?, action?, acceptNewTools?, acceptCodeChange?, allowDowngrade?}` (If-Match unless dryRun; `checkWrite` with `maxBytes` = 4 MiB + 64 KiB) and `GET /api/agents/:name/export`.
    - `src/server/api.routes.ts`: register it.
11. **Web.**
    - New `src/web/components/agentfile.dialog.tsx`: reuses `MarketHireBody`, `MarketUpdateBody`, `HirePreviewBody` and the code-consent parts, plus an Unverified banner.
    - New `src/web/lib/agentfile.drop.ts`: window drop listener and native pull.
    - `src/web/app.tsx`: mount the dialog.
    - `src/web/pages/agents.page.tsx`: Install button and Export action.
    - `src/web/lib/native.bridge.ts`: `takeAgentFiles()`.
    - `src/web/lib/agents.owner.ts:143`: label for `agent-file:` refs.
12. **Native.**
    - `scripts/build.native.ts`: array support in `PlistValue`, the UTI and document types, and the new source in `APP_SOURCES`.
    - New `native/macos/AgentFileOpen.swift`: queue and size cap.
    - `native/macos/AppDelegate.swift`: `application(_:open:)`.
    - `native/macos/WorkspaceBridge.swift`: accept `takeAgentFiles`.
13. **Docs.** `docs/market.md` (new section "Agent files"), `docs/cli.md` (hire `<file>`, export), `docs/dashboard.md`, `docs/native.md`, `CHANGELOG.md`.

**Parallel split.**
- **A** (core), after the shared changes in steps 4–8: 1, 2, 3.
- **B** (CLI): 9.
- **C** (server + web): 10, 11.
- **D** (native): 12.
- B and C start once A's exports exist. D is independent apart from the page pull, which is defined in this doc. Docs (13) come last.

**Tests** (`bun test <file>`; temp HOME, never the real ~/.claude):
- `test/agentfile.parse.test.ts`: round trip; BOM; CRLF in the envelope; unknown key; formatVersion 2 gives the "needs ≥" message; sha mismatch; truncated; over 4 MiB; AppleDouble bytes; Humanloop YAML; bad bundle path; forbidden SKILL.md key.
- `test/agentfile.install.test.ts`: unsigned hire leads to `source:"file"`, skill folder written and blobs cached; code without consent is refused; an agent caller is refused; same content is a no-op; same version with different content is refused; older needs `allowDowngrade`; an edited copy needs keep/take and take writes a backup; name clash gives `-2`.
  - Signed file with the market added becomes `source:"market"`, using the fake market from `test/market.bundle.fixture.ts`.
  - Signed file without the market becomes unverified.
  - A tampered file in a signed manifest gives `bad-signature`.
  - A revoked version is refused.
- `test/agentfile.export.test.ts`: own agent with a skill; a secret in a script is refused with file:line; a market agent exports the pristine signed version.
- `test/agentfile.api.test.ts`: dryRun preview; If-Match; body cap; download headers.
- `test/build.native.test.ts`: plist contains the UTI and the Owner rank (`plutil -lint`).
- Full run: `bun test`, then `bun run typecheck` (if the script exists) and `NATIVE_BUILD_TEST=1 bun test test/build.native.test.ts` on macOS.

## Risks and rollback
- **Unsigned files prove integrity only.** Covered by the label, consent and Protection.
- **Name identity for unsigned files.** Two authors can collide on a name; the second is shown as an update with a diff.
- **Another app may claim `.agent` later on someone's Mac.** The user then picks "Open With"; CLI and drag-drop are unaffected.
- **Rollback.** Everything is additive. Reverting the client leaves `agent-file:` roles working as ordinary custom roles (old clients skip unknown refs? **not verified**, so check `upstreamStates` on the previous release). The plist change is removed by the next app build.

## Questions for the owner (recommended answers)
1. Use `.agent` as the extension? **Yes.**
2. A signed file whose market the receiver hasn't added: install it as unverified with an "add market" hint? **Yes.**
3. Exporting an edited market agent: export the clean signed version and note that edits are left out? **Yes.**

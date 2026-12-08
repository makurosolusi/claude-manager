# Design: agent packages with a bundled Agent Skill (agent-market and claude-manager)

The architect wrote this on 2026-12-07 at the owner's request: "pertimbangkan dari standar industri dan kedepannya" (think about industry standards and the long term). It replaces the patches we rejected: code embedded in the prompt, a download from a URL at run time, and a higher token cap.

## Recommendation
- **What a listing is.** A listing stays one agent. A version may now carry **one Agent Skill folder** next to agent.md.
  - It installs as `~/.claude/agents/<name>.md` plus `~/.claude/skills/<name>/{SKILL.md, scripts/, references/, assets/}`.
  - The agent's front matter gets `skills: [<name>]`. Claude Code then preloads SKILL.md into the subagent, and the scripts never enter the context window.
  - Nothing runs at install time.
- **Rejected: a skill as its own listing with dependencies.** It brings dependency resolution, shared ownership and version pinning, and no current case needs them.
- **Rejected: a Claude Code plugin.** Plugin agents are namespaced and live in the plugin cache, which breaks claude-manager's role pool, divisions and policy. The layout is still plugin-compatible, so a later export is mechanical: `agents/` + `skills/` + a generated `plugin.json`, with an `archive` source and its sha256.
- **The 64k prompt cap is no longer needed.** Drop branch feat/prompt-cap-64k.

## Contract (additive in /v1, signed)
```json
{ "id":"author/screenshot","version":"1.0.0","sha256":"<agent.md>","size":5120,"tools":["Read","Write","Bash","Glob","Grep"],
  "createdAt":"…","keyId":"…",
  "files":[ {"path":"SKILL.md","size":6100,"sha256":"…","mode":"0644"},
            {"path":"scripts/shot.mjs","size":46900,"sha256":"…","mode":"0644"} ],
  "signature":"<Ed25519 over canonical bytes>" }
```
- **Signing.**
  - Today's canonical fields keep their order. `files` is appended only when non-empty, sorted by path, so old manifests keep byte-identical signatures.
  - An old client sees `bad-signature` and refuses (fails closed). It can never install an agent without its skill.
- **Paths.**
  - Relative POSIX paths with segments `[A-Za-z0-9._-]+`. No leading dot, no trailing dot or space, no Windows reserved names.
  - Depth ≤ 4 and length ≤ 200. Paths must be unique ignoring case.
  - Top level: `SKILL.md`, `scripts/`, `references/`, `assets/`, `LICENSE*`. No symlinks.
- **Files.**
  - v1 accepts UTF-8 text only, with these extensions: .md .txt .json .yaml .yml .mjs .js .cjs .ts .py .sh .ps1 .css .html .svg.
  - Caps: ≤ 256 KiB per file, ≤ 32 files, ≤ 1 MiB in total.
  - Mode is `0644` or `0755`.
- **SKILL.md rules.**
  - `name` equals the agent name, and the agent's `skills` contains it.
  - Forbidden keys: `allowed-tools`, `hooks`, `disable-model-invocation: true`, `context`, `agent`.
  - No `` !`cmd` `` blocks.
- **Versions.** A version is immutable, files included. Packs need no change, because a member pins id@version plus the agent.md sha, and that version's manifest pins its files.

## agent-market (server)
- **Contract code.** Types, signature (conditional `files`), a new `contract.bundle.ts` (path rules), and validate.
- **Migration.** A table `agent_version_files(version_id, path, sha256, size, mode, body)`, created idempotently, with immutable and no-delete triggers. Content stays in SQLite, so there is no new blob store.
- **Publish.**
  - `bundle.lint.ts`: paths, types, caps and the SKILL.md rules.
  - `code.scan.ts`: blocks with file:line and never rewrites.
    - Blocks: secrets, hidden or bidi characters, private keys, lines over 2,000 characters (minified code).
    - Warns, which sends the version to review: unknown URLs, `child_process`/`exec`/`eval`, base64 blobs.
  - A new or changed code file always goes to review (reason `contains-code`), even when review is off; staff are exempt.
  - Publish routes get a 2 MiB body cap.
- **Read API.**
  - The manifest carries `files`.
  - `GET …/versions/{v}/files/{path}` serves text/plain with nosniff and is immutable. Paths are looked up in the DB only.
- **UI.**
  - A file tree, a code viewer, and a red badge "Contains code that runs on your machine" on the detail page and on cards.
  - The admin queue shows a diff of the code files.
- **Docs.** docs/contract.md "Package format", plus a CHANGELOG entry.

## claude-manager (client)
- **Contract sync.** Synced from agent-market with the sync script, never edited by hand.
- **Verify.** Every file is checked (size and sha) before it is cached. Install uses the content-addressed blob cache.
- **Install.**
  - `install.bundles.ts` stages to `~/.claude/.cm-staging/`, re-hashes, then swaps the folder in atomically, with rollback.
  - An unrecorded folder in the way is refused as foreign (suggest `--as`).
  - Uninstall keeps edited folders.
- **Edited copies.** update keep/take covers the whole bundle, and take backs up the folder first. fire `--force` also backs up. A revoked bundle is disabled.
- **Code consent.**
  - Hire shows the file list and requires consent: `--accept-code` or a checkbox.
  - An update that changes code asks again. A change to `.md` files only does not.
- **Publish.**
  - Files are collected from `~/.claude/skills/<name>/`. Symlinks are refused.
  - The dry run lists every file, and the review dialog shows full content.
  - Code files get a `scrubCode` pass that refuses on file:line for real secret shapes. It no longer masks shas or other random-looking strings.
- **Paths at run time.** SKILL.md runs `"${CLAUDE_SKILL_DIR}/scripts/shot.mjs"`. If that variable isn't substituted for preloaded skills (spike WP0), install writes the absolute path instead.

## Security
- **What the signature proves.** Integrity and the publisher, not safety.
- **Mitigations.**
  - Immutable signed versions, and a mandatory code review queue with a viewer and diff.
  - Blocking scans and text-only files.
  - No install-time execution, and forbidden SKILL.md keys.
  - Revocation.
  - claude-manager Protection still gates every Bash call.
- **Consent** at hire, asked again when code changes.

## Screenshot package
- **Layout.** `agent.md` holds the role, the questions, the rules, the report and `skills: [screenshot]`. `skill/SKILL.md` holds the run steps, exit codes, guarantees and verification. The skill also carries `scripts/shot.mjs` and `references/limits.md`.
- **Context cost.** About 3–4k tokens per run instead of about 14k.
- **Tests.** The tests point at `skill/scripts/shot.mjs`, so there is one copy. A test runs the collect step and the lint on the package.

## Rollout (file-disjoint work packages)
- **WP0.** Spike `${CLAUDE_SKILL_DIR}` in a preloaded skill.
- **Wave 1.**
  - **WP1:** server contract.
- **Wave 2.**
  - **WP2:** server publish + DB.
  - **WP3:** server read API.
  - **WP4:** server UI.
  - **WP5:** client contract sync.
- **Wave 3.**
  - **WP6a:** client install layer.
  - **WP6b:** client market flows.
  - **WP7:** client publish.
  - **WP8:** client UI.
- **WP9.** The screenshot package, plus docs and CHANGELOGs.
- **Release order.**
  1. Server deploy (inert until someone sends a bundle).
  2. Client release.
  3. Publish screenshot.
- **Rollback.**
  - Server: the migration only adds a table. Yank the bundle versions.
  - Client: an old client ignores the skill folder; document how to remove it by hand.

## Questions for the owner (recommended answers)
1. Should code always go to review, even with review off (staff exempt)? **Yes.**
2. Text files only in v1? **Yes.**
3. One skill per agent, with the same name? **Yes.**
4. Old clients refuse a bundle as "signature not valid", and the listing says "needs claude-manager ≥ X". **Yes.**

Sources, read 2026-12-07:
- code.claude.com/docs/en/skills
- code.claude.com/docs/en/sub-agents
- code.claude.com/docs/en/plugins-reference
- code.claude.com/docs/en/plugin-marketplaces
- agentskills.io/specification
- npm provenance docs
- VS Code extension runtime security

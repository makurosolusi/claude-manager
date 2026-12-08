# Plan: split channel (pinned Bun runtime + small app bundle)

Status: proposal, awaiting owner go/no-go (2026-12-08). Author: architect, saved by the manager.

## Summary (recommendation)

1. **Conditional go.** Build an opt-in "split" channel: a pinned official Bun zip at `<appdir>/runtime/bun-<v>/`, verified against a sha256 pinned in our code, plus one app asset per release (`claude-manager-app.tar.gz`, about 6 MB, for every OS and CPU). Compiled binaries stay the primary channel for terminal installs until the split channel passes §7. The Mac app stays as it is for now (§3b, deferred).
2. **No launcher binary.** Hooks, services and MCP spawn `<runtime>/bun(.exe)` by absolute path, running one stable stub `<appdir>/app/current.js` (`import { main } from "./<ver>/cli.js"`). An update switches version by rewriting that file atomically. A `sh` or `.cmd` shim exists only so `claude-manager` works from the terminal and PATH.
3. **Fail closed.** The PreToolUse group gets `onFailure: "block"`, so a missing bun, a missing app folder or a broken runtime blocks the tool call.
4. **Updates.** `update` detects its channel (`runChannel()`) and downloads only the app asset. The runtime is downloaded only when the pinned Bun version changes. `update --channel split|binary` moves between channels.
5. **Main costs.** A second hook, service and update path to maintain. Protection then depends on runtime flags: a plain `bun` reads `bunfig.toml` and `.env` from the working folder and auto-installs packages, and the compiled build disables these at build time.
6. **Effort.** About 10–14 dev-days, (Mac app shell T7 deferred),, plus a 2-day spike that must pass §7 first.

## 1. Design decisions

- **Ship as runtime + bundle**, not npm or `bunx`: npm and `bunx` drift in Bun version and need `bun` on PATH.
- **Upstream zips** are about 40–54 MB. Bun publishes `SHASUMS256.txt` and a signed `.asc` for each release.
- **Assets ship as files next to `cli.js`.**
  - `scripts/build.ts` gets an `app` mode that reuses the `Bun.build` call (tailwind plugin, splitting, production define) with `outdir` instead of `compile`.
  - That mode writes `monaco/`, `runtime.sha256` and `bun-version` into the tarball.
  - `serveMonaco` decides where to serve Monaco from by whether `import.meta.dir/monaco` exists, not by `Bun.isStandaloneExecutable`.
- **No launcher.**
  - On Windows, `bun.exe` is what the hook's `cmd.exe` form runs (`hook.command.form.ts`).
  - Hooks and MCP never run a `.cmd`. Node refuses to spawn a `.cmd` without a shell (CVE-2024-27980), and cmd re-reads a batch file while it runs.
- **Stub, not versioned paths in settings.**
  - The stub changes only on a runtime bump. That rewrite reuses `goLive` → `reapplyAll`.
  - The alternative fails: if every update wrote versioned paths into settings, any missed consumer would keep pointing at a deleted folder.
- **Bun flags (security).**
  - Every split spawn runs `bun --config=<os.devNull> --no-env-file --no-install <current.js>`.
  - The `env -u` / `cmd set` wrapper still strips `BUN_OPTIONS`.
  - `<appdir>` must never hold a `package.json` or `tsconfig.json`.
- **Mirror the Bun zips.**
  - Copy them once per Bun version into a release tag `bun-runtime-v<v>` (`--latest=false`; `releaseVersion` ignores non-semver tags).
  - Download from the mirror only when upstream fails. The pinned hash stays the same, so trust doesn't change.
  - Never attach the zips to every release.

## 2. Bun version policy

- **Exact pin, not a minimum.** `packageManager: bun@1.4.2` in package.json is the source. `scripts/runtime.pin.ts` generates `src/runtime/runtime.pin.ts`, holding the version and the sha256 of all 6 platform zips (from upstream SHASUMS256.txt).
- **Startup check.** In the split channel, `cli.ts` checks `Bun.version === BUN_PIN.version` before anything else, the hook fast path included. On a mismatch it prints "run claude-manager update" and exits 1. With `onFailure: "block"` that blocks the call.
- **What `onFailure` covers.** A hook that can't start, exits with a code other than 0 or 2, times out, or returns invalid output. Async hooks are exempt.
- **Newer Bun releases** are caught by a non-blocking CI canary job, not by users.

## 3. Updates and channel detection

- **`runChannel()` decides the channel:**
  - `binary` when `isCompiledBinary()`;
  - `split` when execPath is under `<appdir>/runtime/` and `Bun.main` is `app/current.js`;
  - `source` otherwise.
  - `live.json` gains `channel` and `runtime`.
- **No `bun update -g`.** Our updater keeps SHA256SUMS checking, `assertAwake` and `goLive`.
- **Split update:**
  1. Download the verified app tarball.
  2. Extract it to `app/<ver>.tmp`, then rename to `app/<ver>`.
  3. If the pinned runtime is missing: fetch the zip, check the hash, extract, and probe it.
  4. Probe that `bun FLAGS app/<ver>/cli.js --version` prints the tag.
  5. The new code runs `update --finish`, which does `pointCurrent(ver)`, plus `reapplyAll`, a service re-render and the shim when the runtime changed.
- **Migration.**
  - A compiled 3.18 updates to 3.19 the normal way first.
  - From compiled 3.19 or later, `update --channel split` runs the same steps, then moves `bin/claude-manager(.exe)` aside with the `.old-` sweep (on Windows, `.exe` beats `.cmd` in PATHEXT).
- **Rollback.**
  - Back to compiled: `update --channel binary`, which calls `promoteBinary` over the shim and replaces the split hook groups through the manifest.
  - Within the split channel: `pointCurrent(previous)`. Keep the last 3 app folders and the previous runtime.
- **Mac app.** See §3b: it uses the same runtime + bundle. The old "refuse when app-managed" rule is dropped; app and terminal share one install and one updater.
- **Gatekeeper and Defender.**
  - A file our own code downloads gets no quarantine flag or Mark-of-the-Web, and hooks start through CreateProcess, so SmartScreen is not involved.
  - The update's probe absorbs Defender's first scan, so the first hook does not hit the 5 s timeout.
  - Not verified: whether Bun's official binaries are Authenticode-signed (Windows) or notarized (macOS).

## 3b. Mac app on the split channel: DEFERRED (owner 2026-12-08: the app is stable; focus on the terminal channel first)

The app keeps its bundled compiled CLI for now and stays as it is. Revisit after the split channel ships. The design below is kept for that phase.

Why it is allowed: notarization covers only code inside the `.app`. The app already runs an outside program it does not ship (Claude Code, found on PATH or via the "Claude Code location" setting). Our pinned Bun and app bundle can be run the same way. They start through the login shell as separate processes, so the app's hardened runtime and its JIT entitlements don't apply to them.

- **Thin shell.** The app stops bundling the 91 MB CLI (today the app is about 63 MB, mostly that CLI). It runs `<appdir>/runtime/bun-<v>/bun <flags> <appdir>/app/current.js open --start --print --json` instead of `Contents/MacOS/claude-manager`. Target size: a few MB.
- **First launch bootstrap.**
  - If the runtime or app is missing, the app downloads both itself: the same assets, the same pinned sha256 (embedded in the app at build time) and the same SHA256SUMS check. It shows progress and a Retry button.
  - It then runs `install`, writing hooks the same way the terminal flow does.
  - Offline first launch: the app says plainly that it needs one download. Optionally a "full" dmg keeps the bundled runtime + app as a seed.
- **Version compatibility.**
  - The app declares `minAppBundle` (the JS features it needs, such as the `cmWorkspace` bridge messages `saveAgentFile` and `revealInFinder`).
  - The bundle declares `minShell` (the Swift bridge version it needs).
  - On a mismatch the app offers the right update (JS or app) instead of failing half-way. The check runs at launch and after every JS update.
- **One updater.**
  - JS and runtime updates always go through `claude-manager update` (split flow); the app's "Check for Updates…" calls it.
  - The app's own updater only replaces the Swift shell, and only when the shell version changes.
  - The two never write the same files: the app updater owns the `.app`, and claude-manager owns `<appdir>/runtime` and `<appdir>/app`.
- **Files:** native/macos/* (launcher path, bootstrap UI, compatibility check, the updater split), scripts/build.native.ts and scripts/native.signing.ts (no CLI inside; the thin and full dmg variants), docs/native.md. This is task T7, run after T3 and T5 land, because it uses `liveCommand` and `ensureRuntime`.

## 3c. A Bun already installed on the machine

Rule: the user's own Bun is never used by reference and never changed. It belongs to their other projects, and linking to it would let a `bun upgrade` silently change what runs our hooks.

- **Same version and byte-identical to the official binary:**
  - The installer finds `bun` on PATH (or in `$BUN_INSTALL/bin`), runs `bun --version`, and hashes the executable.
  - If the hash equals the pinned sha256 of the official extracted binary (pin it as well as the zip hash), the installer COPIES it into `<appdir>/runtime/bun-<v>/`. That skips the 40–54 MB download.
  - Builds from Homebrew, scoop, npm or a canary have a different hash, so they don't count and the installer downloads instead.
- **Different version or different bytes:** download our pinned runtime. Leave theirs untouched: no upgrade, no downgrade, no PATH change.
- **Our runtime is never put on PATH.** Only the `claude-manager` shim is, so typing `bun` keeps running the user's own Bun.
- **The user's Bun settings must not leak in:**
  - `BUN_OPTIONS` and `BUN_INSTALL` are stripped.
  - `--config=<devNull>`, `--no-env-file` and `--no-install` are always passed.
  - Spike check: does Bun also read a global `$HOME/.bunfig.toml` (or `$XDG_CONFIG_HOME/.bunfig.toml`) despite `--config`? If it does, the hostile-folder gate gets a global-bunfig case, and the fix is to set `XDG_CONFIG_HOME` / `HOME` for the spawn, or whatever Bun documents.
- **Disk.** The copy costs about 50–90 MB once per pinned version. Keep the previous runtime only until the next successful update.

## 4. Tasks (disjoint files; interfaces fixed so all 6 run in parallel after the spike)

| # | Files | Change | Tests | Effort |
|---|---|---|---|---|
| T1 Bundle | scripts/build.ts, scripts/runtime.pin.ts (new), src/runtime/runtime.pin.ts (new), src/server/monaco.assets.ts, src/cli.ts | app build mode + tarball; pin generator; Monaco folder detection; `export main()` + runtime check | test/bundle.build.test.ts | M |
| T2 Runtime fetch | src/runtime/runtime.fetch.ts (new), src/update/update.service.ts | `ensureRuntime`: upstream, then mirror; pinned sha; extract; probe | test/runtime.fetch.test.ts (loopback) | M |
| T3 Live layout | src/install/live.split.ts (new), live.binary.ts, src/update/compiled.binary.ts, src/policy/policy.hook.env.ts | paths, `promoteSplit`, `pointCurrent` (atomic, Windows retry), shims, prune, `liveCommand`, `runChannel` | test/live.split.test.ts and edits | L |
| T4 Consumers | policy.hook.ts, hook.command.form.ts, service.units.ts, service.manager.ts, hooks.read.ts, live.link.ts, doctor.command.ts, guide.cli.ts, process.context.ts, machine.scanner.ts | split hook command; onFailure block; service args from `liveCommand`; process recognition; doctor checks | edits to the hook, service and link tests | L |
| T5 Update/install | update.command.ts, src/update/update.split.ts (new), install.command.ts, setup.service.ts | `--channel` flag; split update and migration; `goLive` picks promoteSplit or promoteBinary | test/update.split.test.ts (loopback release) | L |
| T7 Mac app shell (DEFERRED) | native/macos/*, scripts/build.native.ts, scripts/native.signing.ts, docs/native.md | thin app: run runtime + bundle, first-launch bootstrap, minShell/minAppBundle check, updater split (§3b) | Swift unit tests where present; build test that the .app holds no CLI; manual first-launch on a clean Mac user | L |
| T6 Scripts/CI/docs | install.sh, install.ps1, ci.yml, release.yml, test/bundle.smoke.test.ts (new), docs/install.md, docs/cli.md, CHANGELOG.md | `--channel split` installs; CI bundle job on 4 OSes; Bun canary job; release builds the app asset; mirror job | bundle smoke with a hostile working folder | M |

Interfaces:

```ts
type RunChannel = "binary" | "split" | "source"; runChannel(execPath?, main?): RunChannel
BUN_PIN: { version: string; zips: Record<"darwin-arm64"|"darwin-x64"|"linux-x64"|"linux-arm64"|"windows-x64"|"windows-arm64", { asset: string; sha256: string }> }
ensureRuntime(version: string, opts?: { mirror?: boolean }): Promise<string>
SPLIT_BUN_FLAGS = [`--config=${devNull}`, "--no-env-file", "--no-install"]
runtimeBin(v), appVersionDir(v), currentEntry(); liveCommand(): { command: string; args: string[] }
promoteSplit(appSrc: string, bunSrc: string): Promise<LiveInfo>; pointCurrent(version: string): void
LiveInfo += { channel?: "binary" | "split"; runtime?: string }
```

There is no schema change. `live.json` gains optional fields only; a missing field means `binary`.

## 5. Compared with compiled-only

| | Compiled (today) | Split |
|---|---|---|
| Download per update | ~91 MB | ~6 MB (+40–54 MB only on a Bun bump) |
| First install | ~91 MB | ~50–60 MB |
| Mac app download / update | ~63 MB per app update | a few MB shell (rare) + ~6 MB JS per update |
| Release build | 6 compiles | +1 bundle (both channels ship) |
| Reliability | one file, settings fixed at build | no 91 MB swap and no Windows exe lock per update; adds a pointer file, chunks read from disk, and Defender scanning bun.exe |
| Security | autoload off at build time | pinned zip hash + SHA256SUMS; depends on runtime flags |
| Code | — | about 900–1200 lines including tests, and a second path in hooks, service and update |

## 6. Risks

| Risk | Mitigation |
|---|---|
| A missed flag lets bunfig, .env or auto-install run inside the hook | Release gate: the hostile-folder smoke test on 4 OSes. |
| A long-lived process loads a chunk from a pruned folder | Keep 3 app versions; prune only during `update`. |
| Swapping `current.js` on Windows fails while a hook has it open | Retry loop, plus gate 4 in §7. |
| Fail-closed blocks all tools after a broken update | Intended. `doctor` names the fix, and rollback is `pointCurrent(previous)`. |
| The upstream zip disappears | The mirror tag. |
| A Linux machine has no `unzip` | The install script stops with an "install unzip" hint. |

## 7. Go/no-go evidence (all required)

1. The hostile-folder hook returns deny on mac-arm64, linux-x64, win-x64 and win-arm64, with no preload or `.env` side effect.
2. Fail-closed holds: with the runtime removed, the app folder removed, or `current.js` corrupt, a real Claude Code blocks the call (checked by hand once per OS, simulated in CI).
3. Hook p50/p95 over 200 runs stays within +20% of the compiled binary on each OS, and the first Windows run after a runtime bump stays under 3 s.
4. 500 hook runs while `current.js` is flipped 20 times on Windows: zero hook failures.
5. A binary → split → binary round trip ends identical to a fresh install, with doctor all OK.
6. All dashboard pages, Monaco and xterm load from the bundle with Tailwind applied.
7. Two beta releases pass with no Protection incident.
8. Mac app: on a clean macOS user account with no `~/.claude-manager`, first launch downloads, verifies and starts the dashboard. A JS-only update leaves the app working. A deliberate shell/bundle version mismatch shows the right update prompt, not a broken window.

## Open questions for the owner

- Add `onFailure: "block"` to the compiled channel's PreToolUse hook on macOS and Linux too, as a separate change? Recommendation: yes.
- Is `unzip` acceptable as a Linux requirement for this channel? Recommendation: yes.

## Precedents

- Gradle wrapper, which pins a distribution with `distributionSha256Sum`: https://docs.gradle.org/current/userguide/gradle_wrapper.html
- Corepack, which pins the package manager with an optional hash: https://raw.githubusercontent.com/nodejs/corepack/main/README.md
- VS Code Remote, with one server folder per commit: https://github.com/microsoft/vscode-remote-release/issues/6326
- Sources checked on 2026-12-08: Claude Code hooks (https://code.claude.com/docs/en/hooks), Bun runtime flags (https://bun.com/docs/runtime), bunfig (https://bun.com/docs/runtime/bunfig).

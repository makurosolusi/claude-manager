# Development and releasing

## Development

```bash
bun install
bun test
bun run typecheck
bun run build        # dist/claude-manager for this machine
bun run build:all    # all release targets
bun run dev dashboard   # run the dashboard from source
```

`bun test` stops at once when the running Bun is not the version `packageManager` pins in `package.json`; set `CM_ALLOW_BUN_MISMATCH=1` to run anyway with a warning.

In development, `bunfig.toml` runs Tailwind for the dashboard's HTML import. Compiled builds pass the Tailwind plugin through `scripts/build.ts` instead. The binary ignores `.env` and `bunfig.toml` in the user's working directory.

## Browser QA

QA scenarios (scratch scripts in the gitignored `dist/qa/`) that need headless Chrome must start it with `launchQaChrome` from `scripts/qa.chrome.ts`, never a bare `chrome --headless`. It records each instance in `dist/qa/chrome.pids.json` and reaps instances older than an hour on every launch. Stop one with `stopQaChrome(pid)`, or sweep with `reapQaChrome()`. Set `CHROME_BIN` to use a non-default Chrome.

## CI

`.github/workflows/ci.yml` runs on every pull request and every push to `main`, with read-only permissions. It runs the typecheck, the feedback-server tests, a gitleaks secret scan of the pushed commit range, a `bun-linux-x64` build and the bare-Linux install check. It never publishes. A pull request also runs the whole test suite in 4 shards. A push to `main` and a manual run don't: the suite runs on the Mac that makes the release (see [Release](#release)). The `release` workflow also scans the full history before it builds.

gitleaks is the pinned release binary (v8.30.1), downloaded by URL and checked against a sha256 written in the workflow. To upgrade, take the new version's `gitleaks_<version>_checksums.txt` from the official release page and change the version and sha in both workflows.

If the scan reports a finding:

- A real secret: revoke it first, then remove it. Rewriting history is not enough.
- A fake value in a test fixture: add its fingerprint (`commit:file:rule:line`, printed with each finding) as one line to `.gitleaksignore`. Never allowlist a path or a rule. Run `gitleaks git --redact` locally to reproduce; `--redact` keeps the secret out of logs.

## Releasing

Every branch with a user-facing change adds a one-line fragment, `changes/<slug>.<new|improved|fixed|breaking>.md`, instead of editing `CHANGELOG.md`; `bun scripts/check.changes.ts` flags a branch that changes `src/` without one. The format is in [whatsnew.md](whatsnew.md).

1. Bump `version` in `package.json`.
2. Add a `CHANGELOG.md` entry for that version. The release notes are taken from it. `bun scripts/release.ts` does steps 1 and 2 for you: it folds the `changes/` fragments into `## [Unreleased]`, deletes them and dates the section.
3. Push a tag named `v<version>`, for example `git tag v0.1.0 && git push origin v0.1.0`.

The `release` workflow does not run the tests. It publishes only a commit with proof that they passed: a `full-suite` commit status of `success`, or (old tags) `check (1)` to `check (4)` all green. When you tag by hand, first push the commit, then run `bun scripts/release.suite.ts --record` on it.

The `release` workflow checks that the tag matches `package.json` and that the proof exists, runs the typecheck and `build:all`, then publishes the binaries (including `claude-manager-windows-x64.exe` and `-arm64.exe`), `SHA256SUMS`, `install.sh` and `install.ps1` as a GitHub release. `install.ps1` is listed in `SHA256SUMS`. After a tag push, the `windows-smoke` job downloads each Windows build, checks its sha256, runs `install.ps1` and checks that the hook denies with `BUN_OPTIONS` set, on `windows-latest` (x64) and `windows-11-arm`.

When you release several versions in a row:

- Push the tags one at a time, and wait for each workflow run to finish before the next.
- Re-run the workflow for an old tag with `workflow_dispatch`, choosing that tag.
- Only the highest version gets `--latest`. The workflow sets it only when the tag is the highest semver tag, so old tags never take the mark. To fix it by hand, use `gh release edit <tag> --latest`.
- To fix notes after the fact, use `gh release edit <tag> --notes-file <file>`.

## Release

`bun scripts/release.ts <version>` runs the whole release, one line per step with its elapsed time. Steps, each with a hard timeout: preconditions (clean tree, `main` not behind `origin/main`, non-empty `## [Unreleased]`, a greater semver, a free tag); `release/<v>` branch with the version bump and CHANGELOG roll; gitleaks on `origin/main..HEAD`; the clean-clone preflight; the full suite on this Mac; CI gate (branch pushed, the suite's pass recorded as the commit's `full-suite` status, `ci.yml` dispatched on the branch, job `check (1)` green; a failed job is rerun once only if every failed test is in `KNOWN_FLAKES` in `scripts/release.lib.ts`); fast-forward `main`, push, tag; wait for `release.yml`; verify; delete the branch.

Verify reads the release with `gh api` and compares each asset's `digest` with its line in `SHA256SUMS` (the only file fetched, `curl --max-time 20`). `install.sh` is not in `SHA256SUMS` because `release.yml` checksums only `claude-manager-*` and `install.ps1`. It never downloads binaries.

The full suite (`bun scripts/release.suite.ts`, also usable on its own; `--record` posts the status) needs a clean tree, runs each test file in its own process at low priority with a 75-minute limit, and writes its output to `dist/suite/`. Every complete run, passed or failed, is kept in `dist/suite/result.json`: a passed commit is not tested twice, and when only test files (`test/**/*.test.ts`, `.tsx`), `package.json`, `CHANGELOG.md` or `changes/` differ since then, only the failed files, the changed test files and (for the last three) the tests that read them run. Any other change, including a test helper, runs the whole suite. If only known flaky tests fail, their files run once more.

`--dry-run` runs only the preconditions and prints the plan. `--resume-from <step>` (a number 1-11 or a step name) continues after a fix; a failure prints the exact command. The script never forces a push and never retags.

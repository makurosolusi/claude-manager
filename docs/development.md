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

In development, `bunfig.toml` runs Tailwind for the dashboard's HTML import. Compiled builds pass the Tailwind plugin through `scripts/build.ts` instead. The binary ignores `.env` and `bunfig.toml` in the user's working directory.

## Releasing

1. Bump `version` in `package.json`.
2. Add a `CHANGELOG.md` entry for that version. The release notes are taken from it.
3. Push a tag named `v<version>`, for example `git tag v0.1.0 && git push origin v0.1.0`.

The `release` workflow checks that the tag matches `package.json`, runs tests, the typecheck and `build:all`, then publishes the binaries, `SHA256SUMS` and `install.sh` as a GitHub release.

When you release several versions in a row:

- Push the tags one at a time, and wait for each workflow run to finish before the next.
- Re-run the workflow for an old tag with `workflow_dispatch`, choosing that tag.
- Only the highest version gets `--latest`. The workflow sets it only when the tag is the highest semver tag, so old tags never take the mark. To fix it by hand, use `gh release edit <tag> --latest`.
- To fix notes after the fact, use `gh release edit <tag> --notes-file <file>`.

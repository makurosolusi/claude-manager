# Install, upgrade and uninstall

## Manual install

Download `claude-manager-<os>-<arch>` and `SHA256SUMS` from the Releases page, then verify and install:

```bash
grep ' claude-manager-darwin-arm64$' SHA256SUMS | shasum -a 256 -c   # Linux: sha256sum -c
mkdir -p ~/.local/bin
chmod +x claude-manager-darwin-arm64 && mv claude-manager-darwin-arm64 ~/.local/bin/claude-manager
```

If the shell prints `Permission denied`, the file is not executable. Run `chmod +x` on it.

## The live hook binary

`install` and `update` also put `claude-manager` on your PATH: they link `~/.local/bin/claude-manager` (or `$CLAUDE_MANAGER_INSTALL_DIR`) to the live copy, so the terminal, the hooks and agents all run one binary. This is how a local build (`./dist/claude-manager install`) becomes available from any terminal. If the directory is not on PATH, they print a line to add to your shell profile (they never edit it). An existing `claude-manager` there that is a link or an `install.sh` copy is replaced by the link; anything else is left alone with a warning. `--no-link` skips it, `uninstall` removes the link only when it points at the live copy, and Windows is skipped. `install.sh` still installs the release binary into that directory, and the next `claude-manager install` swaps it for the link.

Hooks run a private copy at `~/.claude-manager/bin/claude-manager`, which only `install` and `update` replace, so a dev build cannot change the live hook. `doctor` warns when the hook points elsewhere, and `install` repoints it.

`update` checks that the new binary runs before it replaces the old one.

## Hooks

`install` adds lifecycle hooks to `settings.json`, each running `claude-manager hook <name>` from the live copy: `session-start`, `pre-compact`, `stop`, `session-end` and, new in 1.0.0, the async `user-prompt-submit`. The last one records [owner orders](policy.md#owner-orders); it never prints, never blocks a prompt and does not store the prompt text. `uninstall` removes the hooks byte for byte, and `doctor` checks that each one points at the live binary. Older installs get the new hook when you run `claude-manager install` again.

## Upgrading

```bash
claude-manager update --check         # is a newer release available?
claude-manager update                 # download, verify SHA256, replace the binary
```

`update` verifies the SHA256 checksum, then refreshes the live copy. `install` and `update` promote the binary, recompile the policy snapshot and restart the host and an installed [service](service.md). Both refuse while sleep mode is on. Run `claude-manager doctor` afterwards; it flags a hook that points elsewhere and a snapshot compiled by another version. Run `claude-manager install` once to fix either.

The Windows binary has no self-update. Download the new `.exe` from the Releases page.

## Uninstall

```bash
claude-manager uninstall                    # user scope (~/.claude)
claude-manager uninstall --scope project    # project scope (./.claude)
claude-manager uninstall --dry-run          # show what would change
claude-manager uninstall --purge-data       # also delete ~/.claude-manager (only when no scope is still installed)
```

- `uninstall` removes the role files and settings keys that `install` wrote, and it leaves your own agents alone. Files you edited after installing are kept and reported.
- `settings.json` is restored byte for byte only when it is unchanged since install. Otherwise only the keys `install` wrote are removed and the file is re-serialized.
- The live copy at `~/.claude-manager/bin` stays, unless you use `--purge-data`.
- It removes the PATH link at `~/.local/bin/claude-manager` once no scope is installed, only when it points at the live copy.
- It does not delete the binary. Remove it with `rm ~/.local/bin/claude-manager`, or from the directory you installed it to.

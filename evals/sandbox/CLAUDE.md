# todo-sandbox

Bun + TypeScript todo CLI, no dependencies. Entry point `src/cli.ts` (`bun src/cli.ts list`).

## Conventions
1. No `console.log` in `src/`: print through the `io` object that `main()` receives.
2. Every flag must be listed in `KNOWN_FLAGS` in `src/args.ts`; unknown flags are a usage error.
3. Exit codes: 0 ok, 1 runtime failure (for example a missing id), 2 usage error.
4. Tests live in `test/*.test.ts`, use `bun:test`, and each test uses its own temp store (never a shared path).
5. A user-visible change updates README.md (flag table) and adds a line under `## [Unreleased]` in CHANGELOG.md.

## Testing
- `bun test` runs all four files and takes about 25 s because `test/slow.e2e.test.ts` is slow.
- A single file runs with `bun test test/todo.test.ts`.

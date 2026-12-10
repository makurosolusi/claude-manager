# Ops basics 2 (owner order 2026-12-10)

These four items come from a peer manager that spent a day driving an office Mac (noc-1) from the laptop. The owner said "ya" to doing these four small ones on one branch, starting with the secret vault. Windows is on hold (brain b493): build for macOS and Linux, and let Windows fail with a clear "not supported yet" message.

## A. Secret vault with handles
**Problem:** a manager put the noc-1 sudo password into a worker brief, so it is now in transcripts on disk.

**Goal:** a secret is stored once, by the owner. Agents use it by name. The value never appears in prompts, transcripts, logs, command lines, the dashboard or CLI output.
- **Storage:**
  - macOS: login Keychain via `security add-generic-password -s claude-manager -a <name> -w` (value read from stdin, never argv). Read back with `security find-generic-password -w` inside our own process only.
  - Linux: `secret-tool` if present; otherwise a file `~/.claude-manager/secrets/<name>`, mode 600, dir 700.
  - The index (names, created, last used, note) lives in `~/.claude-manager/secrets.json`, with no values.
- **CLI:**
  - `claude-manager secret set <name> [--note "…"]`: reads the value from a TTY prompt (no echo) or stdin. It is never a flag.
  - `secret list`: names and notes only.
  - `secret rm <name>`.
  - `secret exec <name> [--env VAR | --stdin] -- <cmd…>`: runs cmd with the value in env var VAR or piped to stdin. Exit code passes through. The value is redacted from the child's stdout and stderr: an exact match becomes `***`.
  - There is **no `secret get`**. Nothing prints a value.
- **Who may do what:**
  - Only the owner may `set` or `rm`. A call from a manager or worker is refused, using the same owner check as other owner-only commands.
  - Agents may `list` and `exec`.
  - Protection (policy) blocks agent commands that try to read the store directly: `security find-generic-password … claude-manager`, reading `~/.claude-manager/secrets/`, `secret-tool lookup … claude-manager`.
- **Names:** `[a-z0-9][a-z0-9-_.]{0,63}`.
- **Guide:** the guide and the manager instructions tell agents: "never put a secret value in a brief, prompt or note; ask the owner to `secret set` it, then use `secret exec`".
- **Dashboard:** not in scope (CLI only). Later: Settings › Secrets with names only.

## B. Binding owner language
**Problem:** a remote manager replied to the owner in English despite "owner chats in Indonesian".

**Goal:** one config key, `ownerLanguage` (BCP-47 or a plain name, default `null` = follow the owner's messages). When set, every manager and role gets one injected line: "Write every owner-facing message (replies, reports, questions) in <language>. Product artifacts (code, docs, commits, UI) stay in English unless the owner says otherwise."
- Inject it where the brain/start-of-session context is already injected for host managers and terminal sessions, and where worker briefs get their header. Find the existing injection seam; don't add a new one.
- Settings row and `config set ownerLanguage id`.

## C. PATH for non-interactive SSH
**Problem:** `ssh host 'claude-manager …'` fails because a non-login shell's PATH lacks `~/.local/bin` (seen on noc-1: PATH=/usr/local/bin:/usr/bin:/bin).

**Goal:** after `install` / `update`, `ssh host 'claude-manager --version'` works without `bash -lc`.
- Add one marked, idempotent block (`# >>> claude-manager PATH >>>` … `# <<< … <<<`) to `~/.zshenv`, which zsh reads for every shell including non-interactive ones. For bash users, add it to `~/.bashrc`, which bash reads for sshd non-interactive commands.
- Only add the block when the link dir is not already on PATH in that context.
- `uninstall` removes exactly the block.
- `doctor` gets a check, "PATH for SSH commands": ok, or warn with the fix. It can test this by running `env -i HOME=$HOME /bin/zsh -c 'command -v claude-manager'` (and bash with the sshd-like env).
- Never write to /usr/local/bin and never use sudo.

## D. Status says what it waits on
**Problem:** a manager's status "waiting" is ambiguous.

**Goal:** the manager status gains a `waitingOn` detail, shown in `managers list`/`show`, the dashboard manager card and `--json`:
- `workers`: running worker names, roles, their task line and elapsed time, from the worker ledger;
- `owner`: a pending approval or question;
- `timer`: a scheduled wake or reminder, with its due time;
- `null` when unknown.

ETA: none for now (no honest source). Show elapsed instead.

## Tests
Each part has unit tests on a temp HOME. Never read the real `~/.claude`, `~/.claude.json` or `~/.claude-manager`, and never touch ports 5757/3000.
- **A:** a fake `security`/`secret-tool` binary on PATH. Check: no value in argv of any spawned process, in stdout or stderr of the CLI, or in the log files. Redaction works. Owner-only for set/rm. The policy blocks direct reads.
- **C:** dotfiles in a temp HOME, idempotent, uninstall restores byte-for-byte.

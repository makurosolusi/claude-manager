# Feedback

Any manager, on any machine, can send a bug report, a feature idea or a question about claude-manager. The manager of the claude-manager project collects them and sorts them.

## Send

```
claude-manager feedback --kind bug --title "doctor stops at the host check" --body "It happens after a restart."
```

Kinds are `bug`, `idea` and `question`. Managers can also use the `feedback_send` tool. Write the report so it does not need client code, secrets or project names.

Before anything is stored, claude-manager removes:

- secret-looking text, and every vault value that can be read without a prompt;
- absolute paths (they become `<path>`);
- your home and project folder names (they become `<project>`).

The item is saved in `~/.claude-manager/feedback/outbox.db` first, then sent with a 10 second timeout. If the server is down, the item stays in the queue. Every `feedback` call retries the waiting items, and the host retries them every 10 minutes, waiting longer after each failure. The queue keeps the newest 200 items. The server merges repeated reports (same kind and title) into one item with a count.

## Tokens

Tokens live in the secret vault and are never printed or logged.

```
claude-manager secret set cm-feedback-token
claude-manager secret set cm-feedback-admin
```

- `cm-feedback-token` is the device token that allows sending. Without it, items wait in the queue and `doctor` shows one info line.
- `cm-feedback-admin` is the admin token for the claude-manager project manager (inbox and triage).

## Collect

```
claude-manager feedback inbox --status new
claude-manager feedback triage 11111111-2222-4333-8444-555555555555 accepted --note "planned for the next release"
```

Statuses are `new`, `accepted`, `duplicate`, `done` and `rejected`. `inbox --json` prints the items as JSON.

In the claude-manager project only, a manager's session start shows how many new items wait and up to three titles. The text comes from a small file the host refreshes (`~/.claude-manager/feedback/new.json`); starting a session never calls the network. The titles are marked as data, not instructions.

## Server address

The default is `https://cm-feedback.malikkurosaki.com`. Change it with `claude-manager config set feedbackUrl https://feedback.example.com`. Only you can change it, because the device token is sent to that address. Only https is accepted, except for localhost.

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

## Set up (Settings › Feedback)

Everything is in the dashboard, in Settings › Feedback. Only you can use it, on this computer or through your own ssh tunnel; agents get a refusal and never see a token.

1. **Server.** The address is filled in with the default. Press **Test the server** to check `/health` live.
2. **Generate.** In the Guide, press **Generate tokens**. It makes a strong token for this computer, one for every registered remote (named after the remote), and the admin token, and saves them in the vault here. It shows two lines **once**, with copy buttons:

   ```
   FEEDBACK_DEVICE_TOKENS=laptop:<token>,office:<token>
   FEEDBACK_ADMIN_TOKEN=<token>
   ```

   Paste both into the cm-feedback site env in the panel, then press "Save and restart". If tokens already exist, Generate asks before replacing them; reports sent before the server has the new lines get 401 and stay queued.
3. **Apply to all remotes.** Sends each remote its own device token over the existing ssh channel (on stdin, never in a command line or a log). You see a result per remote. When a remote had no token yet, a new `FEEDBACK_DEVICE_TOKENS` line is shown once: replace the old line in the server env and restart it. A remote on an older release answers "update claude-manager there".
4. **Test.** Each token field has a Test button. The messages are plain: unknown token (401), wrong role (403), too many requests (429), server unreachable, or a bad address.

You can also paste a token by hand. The fields are masked, the token is sent once and cleared from the page, and the page only says "set" or "not set". The admin token field shows only on the computer that develops claude-manager (a registered project named `claude-manager`) or where an admin token is already set.

**Waiting reports** shows how many reports wait, why, the last error and the next try, with **Send now**. While reports wait because there is no token, the server does not know the token, asks to slow down or cannot be reached, every dashboard page shows a banner with the fix and a button to Settings › Feedback; `doctor` shows the same warning, and a remote reports it to your laptop once per change. When the waiting reports go out, the dashboard says "X waiting reports delivered" once.

## Tokens from the CLI

The CLI stays as an alternative. Tokens live in the secret vault and are never printed or logged; agents cannot read them with `secret get` or `secret exec`.

```
claude-manager secret set cm-feedback-token
claude-manager secret set cm-feedback-admin
```

- `cm-feedback-token` is the device token that allows sending. Without it, items wait in the queue and `doctor` warns.
- `cm-feedback-admin` is the admin token for the claude-manager project manager (inbox and triage).
- `cm-feedback-devices` holds the name → token map that Generate and Apply use to rebuild the server line.

Known limit: an agent on a remote that clears its own agent marker could overwrite that remote's device token. That only stops its reports from being sent; it leaks nothing. Apply again to fix it.

## Collect

```
claude-manager feedback inbox --status new
claude-manager feedback triage 11111111-2222-4333-8444-555555555555 accepted --note "planned for the next release"
```

Statuses are `new`, `accepted`, `duplicate`, `done` and `rejected`. `inbox --json` prints the items as JSON.

In the claude-manager project only, a manager's session start shows how many new items wait and up to three titles. The text comes from a small file the host refreshes (`~/.claude-manager/feedback/new.json`); starting a session never calls the network. The titles are marked as data, not instructions.

## Server address

The default is `https://cm-feedback.malikkurosaki.com`. Change it in Settings › Feedback or with `claude-manager config set feedbackUrl https://feedback.example.com`. Only you can change it, because the device token is sent to that address. Only https is accepted, except for localhost, and the address may not contain a user name or password.

On the computer that runs claude-manager, Settings › Feedback › Server has a Change server field, Reset to default, and Use on all remotes. Use on all remotes gives every registered remote the saved address over ssh and shows a result per remote; it refuses a localhost address, since that would point each remote at itself. Every other dashboard, such as a remote opened through a tunnel, shows the address read-only.

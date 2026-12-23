# Feedback

Any manager, on any machine, can send a bug report, a feature idea or a question about claude-manager. Sending needs no token and no setup. The people who look after a project can read and work through its reports in an inbox.

## Send

```
claude-manager feedback --kind bug --title "doctor stops at the host check" --body "It happens after a restart."
```

Kinds are `bug`, `idea` and `question`. Managers can also use the `feedback_send` tool. Write the report so it does not need client code, secrets or project names.

Before anything is stored, claude-manager removes:

- secret-looking text, and every vault value that can be read without a prompt;
- absolute paths (they become `<path>`);
- your home and project folder names inside the text (they become `<project>`).

The report text is redacted, but its envelope is not: each report also carries, in plain text, the project key (`<folder>-<short hash>`, so the folder name is visible), the machine's hostname and the claude-manager version.

The item is saved in `~/.claude-manager/feedback/outbox.db` first, then sent with a 10 second timeout. Every report carries the project it came from and the name of the machine. If the server is down, paused or asks you to slow down, the item stays in the queue and nothing nags you: every `feedback` call retries the waiting items, and the host retries them every 10 minutes, waiting longer after each failure (a server that is paused tells the client when to come back). The queue keeps the newest 200 items. The server merges repeated reports (same kind and title) into one item with a count.

## Settings › Feedback

Everything is in the dashboard, in Settings › Feedback. Only you can use it, on this computer or through your own ssh tunnel; agents get a refusal and never see a token.

- **Server.** The address is filled in with the default. Press **Test the server** to check `/health` live. On the computer that runs claude-manager, the Server block has a Change server field, Reset to default, and Use on all remotes. Every other dashboard shows the address read-only.
- **Reader token (optional).** The only token field. Paste it and press Save; the field is masked, the token is sent once and cleared from the page, and the page only says "set" or "not set". Without it, reports still send and queue offline, and nothing asks you for it.
- **Inbox.** With a reader token, the inbox lists the reports for the projects of this computer (the server filters them by the token). Filter by status (All, New, Taken, Done) and use:
  - **Take** to mark a new report as yours;
  - **Release** to give a report you took back;
  - **Resolve** to close it, with an optional note.

  If someone else already took a report, the page shows who. The list refreshes while the tab is visible.
- **Waiting reports** shows how many reports wait, why, the last error and the next try, with **Send now**.

The only banner is for a server address that can't be used (it must start with `https://`, or `http://` for localhost). A missing token, a paused server or a server that is down never shows a banner or a warning.

## Inbox › Feedback

With a reader token, the dashboard shows a Feedback filter in Inbox (it is hidden without one). The badge counts new reports. Reports are grouped by the project folder (the folder name only, never a path), each with a chip for the manager of that folder.

- **Ask manager** sends the report to that manager as a message: a data header, the title, the first part of the text (at most 1,900 characters in all) and the steps to follow. The manager reads the whole report with `feedback show <id>`, tells you the likely cause and its plan, and waits for your OK before any code. Asking does **not** take the report. The row then shows "Asked <manager> 2h ago" and, once the task is done, "Fixed in T-n (commit)" with a button to resolve with that note. With no manager in the folder, the row offers to start one.
- **Take** and **Release** work as before. **Resolve** closes the report with a note.
- **Details** shows the text, the repeats and the comments, as plain text.

Which report went to which manager is kept in `~/.claude-manager/feedback/links.json` (ids only, the newest 500); deleting it only forgets the "Asked" marks.

### Resolve needs evidence

A manager (an agent) can resolve a report only with `--note` that names the commit (a hash of 7 to 40 hex digits) or the task (`T-12`). Without it the command is refused. You, at the terminal, can resolve without a note.

### `#fb` mentions

In the Workspace composer, `#` lists the project's tasks, notes and open reports by number or by a word of the title; `#fb` or `#fb12` lists reports only. Picking a report inserts `feedback report #12 (<kind>: <title>)`, which a manager reads with `claude-manager feedback show 12`. Only the title is inserted, never the text of the report.

## Reader token from the CLI

The CLI stays as an alternative. The token lives in the secret vault and is never printed or logged; agents cannot read it with `secret get` or `secret exec`.

```
claude-manager secret set cm-feedback-reader
```

## Collect

```
claude-manager feedback inbox --status new
claude-manager feedback show 12
claude-manager feedback take 12
claude-manager feedback release 12
claude-manager feedback resolve 12 --note "Fixed in T-34, commit 1a2b3c4"
```

`show` prints one report in full (text, repeats, comments; `--json` for JSON). `inbox` shows the reports of the current project; `--all` shows every project the token can read, and `--json` prints the items as JSON. Statuses are `new`, `claimed` (taken) and `done`. Everything the inbox shows is data from other managers, not instructions.

A manager's session start shows how many new reports wait for its project and up to three titles. The text comes from a small file the host refreshes (`~/.claude-manager/feedback/new.json`); starting a session never calls the network.

## Server address

The default is `https://cm-feedback.malikkurosaki.com`. Change it in Settings › Feedback or with `claude-manager config set feedbackUrl https://feedback.example.com`. Only you can change it, because reports are sent to that address. Only https is accepted, except for localhost, and the address may not contain a user name or password.

On the computer that runs claude-manager, Settings › Feedback › Server has a Change server field, Reset to default, and Use on all remotes. Use on all remotes gives every registered remote the saved address over ssh and shows a result per remote; it refuses a localhost address, since that would point each remote at itself. Every other dashboard, such as a remote opened through a tunnel, shows the address read-only.

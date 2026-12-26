# UX round 4: the remaining pages (T-1662)

Seen at 1440 light on the demo data. Same pattern as rounds 1 to 3: one page header, one sentence that says how
things stand, one main action, facts that lead somewhere, details folded. Reuse the shared parts; add none unless a
part is needed twice.

Rules for every page:
- What the owner can reach today stays reachable. A control may move into a menu or a fold, never away.
- No command to type where a button can do it. No raw key, id or path as a name.
- A tile or a chip that does nothing on click becomes a filter, a link or a sentence.
- Every state: loading, empty, error with a way out, read-only, 390 px and 1440 px, light and dark.
- What the owner must do: nothing.

## Package 1: Team (Agents, Divisions, Roles, Bot faces)

- **Agents header:** four buttons become one main "Add agent" menu: New agent, Browse market, Hire from a plugin,
  Install agent file. Same dialogs behind it.
- **Agents, one count:** the page says 13 helpers, 12 active, 12 agents and 11 elsewhere. One count with one meaning in
  the header sentence, for example "12 on your team, 3 worked this week. Archie cost the most: est. $1,029.84". Tabs
  keep their own counts. The Default card keeps the team row and drops the numbers said above it.
- **Cards:** the select box shows on hover, on keyboard focus, on touch screens and while something is selected.
  "Not used in 30 days" is said once per card, not twice.
- **Divisions:** the empty block below the only card repeats the header. Replace it with one card of the same size as
  the others: "New division", with one sentence on why, and the same dialog.
- **Division detail:** tiles with zero are left out; if all are zero, one sentence ("No work in 30 days") and the
  members first.
- **Roles:** the same name shape for every row: built-in helpers get a readable name ("General helper", "Fork of the
  chat", "Your own chat") with the raw name beside it in mono, as preset agents have now. No coloured boxes for some rows and plain
  text for others.
- **Bot faces:** clicking a face opens a small menu, "Use for…", with the owner's agents; choosing one saves it
  and shows a toast with Undo. "Copy its name" stays in that menu. Colour, size and preview fit one row at 1440.
  Preset agents whose face cannot be changed are not offered, or say why.

## Package 2: Tools, Hire, Remotes, Inbox, Telegram

- **Tools tiles are filters:** "Never used 92" and "Send out or can't be undone 31" filter the list, look pressed while
  on, and clear with the same click. "New 0" is left out when zero. The groups open when a filter or a
  search is on, and show only what matches, with "8 of 12".
- **Hire, first use:** at 390 px the button is on the first screen (smaller preview cards). At 1440 the button
  has a normal width.
- **Remotes, empty:** when `~/.ssh/config` names hosts, "Add a remote" offers them to pick (names only, never keys or
  the file's other content), and the test runs in place. The three written steps go behind "What it needs" once hosts are
  offered; with no hosts they stay. Reading the file is local and read-only; a missing or unreadable file means no list, no error.
- **Inbox, nobody connected:** "New message" goes to the connect step instead of an empty dialog; one main button on the
  screen, not three.
- **Telegram, not linked:** no composer until it is linked. The setup card is the only thing asking.

## Package 3: Knowledge and Projects

- **Notes:** the project's name, never the raw key (`-tmp-ux-audit-Projects…`). On a wide screen the note opened last (else
  the newest) is open at once; on a phone the list stays first. An address with a note in it always wins.
- **Memory:** the page opens on the project worked in last instead of "Pick a project"; the explanation moves
  behind "What is this?". Global stays first in the list.
- **Learning:** one sentence of verdict from the facts that exist ("Too early to say: nothing to compare yet", "Your
  manager repeated 2 mistakes, 5 before"). The rows fold under "Details"; rows without data say so there once.
- **Manager brain (one project):** title is the project's name; sections with notes first, empty ones as one line
  "Empty: goal, risks, …" where each word adds a note there; the "0/15" counter shows only when nearly full.
- **Projects:** spend here is smaller than on Usage because temporary or removed folders are hidden. The spend tile says
  so: "$1,425.44, plus $3,343 in 9 hidden folders", and the click shows them. "Cache 99.4%" stays, only coloured when it is bad.

## Package 4: Settings

- **Protection, how Claude works:** one line with the current choice and what it means ("Auto. Claude does the work
  after a safety check and asks you rarely"), then compact choices: name and one sentence each; the By itself, Asks and Never lines show for
  the selected one. Radio group with arrow keys. The dangerous choice stays last, marked, with its confirm step as now.
- **Protection, not set up:** "Run claude-manager install" becomes a button that does it, with progress and the result
  in place, if the dashboard already has a safe way to run it; otherwise the button opens the existing set-up step. When run from
  source in development, say nothing.
- **Protection, wording:** "View in Logs" is "See it in Activity".
- **Models:** the command in "No main agent" becomes a button that sets the default division, with Undo. "Hierarchy"
  becomes "Who runs on which model". Names of agents as elsewhere (Archie, Cody), dollars and requests in words.
- **General:** Name style uses the shared select.
- **Claude Code:** at 390 px one tab row at a time: the settings tabs become the back link or a menu, and the page's own tabs scroll.
  The version card fits two lines: version, auto-update, last check, and Update only when there is an update.
- **Old addresses:** `/budget`, `/protection`, `/models`, `/market`, `/claude` and other names of a page that moved open the right page.

## Order and checks

Four packages in parallel, on separate files. Then pictures of every page at 1440 and 390, light and dark, an independent review of
the diff, and only then the merge.

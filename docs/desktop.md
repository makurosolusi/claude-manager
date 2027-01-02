# Hands-free

Agents can use the mouse and keyboard of your Mac, for apps that have no command or web way. You watch, you can stop them,
and they ask before risky steps. It is off until you turn it on. It needs a Mac with macOS 14 or newer.

## Turning it on

1. Open **Hands-free** in the menu and press **Turn on**.
2. Turn on two switches in macOS: **Accessibility** (to click and type) and **Screen Recording** (to see the window).
   The row in macOS is called "claude-manager", with the app's icon. The page shows **On** by itself.

macOS may later turn a permission off, or ask about Screen Recording again. The page and "Needs you" then say which one.

## What you see

- Who is using the Mac, what it is doing now (in a list of steps also which one, such as "Step 3 of 8"), and who is next.
  One agent at a time.
- When an agent works in a window behind yours: which app that is, on the page and as a mark next to
  **Hands-free** in the menu.
- On this Mac: the window an agent works in behind yours, renewed about every second. For the window in front, the last
  picture the agent got.
- On a paired device elsewhere (your phone, for example): a live picture of the screen, or of the window an agent works in
  behind yours.
- Password fields are blacked out. Privacy mode hides the picture on this Mac's page; a live picture you open on a paired
  device stays, as with the agents' browsers.
- Pictures are deleted two minutes after the last agent is done.

## When it asks

An agent asks before it pays, sends, calls, publishes, deletes, logs in, installs or signs something; before it acts in
this app itself; and before it ends a program or process, as with Quit or Force Quit.

In a program that can run commands or change the Mac (System Settings, a terminal, a code editor, Script Editor, a launcher such as Raycast,
Installer, Disk Utility, Activity Monitor) a second look at the picture says what each step leads to: you are asked when it runs or changes
something, or when the look cannot tell. Scrolling and marking text go at once. These always ask there: Enter without a button that has a name, a line break in typed text, pasting,
a middle click, answering an Open or Save window, dropping something into such a program, closing its window and quitting it.
In System Settings, Disk Utility and Activity Monitor looking around goes without a question: choosing a row or tab, and clicking or typing in the search field; in Activity Monitor also sorting by a column. A row there may have any name, such as Touch ID & Password: it only opens its page. In programs it need not ask in, a button that only says Stop goes too, unless it says that it stops a program or process.

When the screen does not say what a step does (a button without a name, Enter or a shortcut outside a plain text, letters typed where no text
field is known), the agent must say what it leads to. If it says send, call, delete, pay, post, leave, accept or run, you are asked. If it says that nothing
follows, a second look at the picture checks that; you are asked only when that look sees something else or cannot tell. A program being new or unknown is never the reason.

What you ordered yourself goes without a question. When a risky step would ask you, your own messages to that agent are read first: the newest 12 of the
last 24 hours and those of the last 7 days whose request is still open (24 at most), or the words of your quick order. If one of them asks for exactly this step, such as "send Rina that 7 is fine" before the press on Send, it goes, and the
audit says that you ordered it. Your words are never written there. Asking only to look, draft or check is no order, and an order you took back does not count.
A long text you pasted is not read as your order either. An order for one thing counts once; an order for all of them counts until each is done. After your No only
a newer message of yours can order that step again. For this, what was done on your word and what you said No to is kept for 7 days for each chat, on this computer
and without the text that was typed; the browser reads the same list.
A file you ordered yourself ("send report.pdf to Budi") goes without a question too, when the agent chooses it with `file` in the Open window of the program: only then the
step says which file it is. You must have named it, attached it to your message or described it so that its name fits. The press on Send after it is checked by itself.
When it is not sure, or there is no answer within 6 seconds, you are asked. Each step is checked anew. Paying, an amount of money beside the button (unless the step
deletes, leaves or runs something), files an agent pastes, drags into another program or saves in one of the places below, a file chosen from such a place or with a path
longer than 300 characters, other steps in an Open or Save window, drawings, steps in claude-manager's own window and `desktop` commands from your own shell always ask as
described here.

You choose what is asked:

| When does the agent ask first? | What it does |
|---|---|
| Only risky steps you did not ask for (default) | As described here |
| Every risky step | Every step nobody can name is asked too, without a second look, and so is what you ordered yourself |
| Almost never | Nothing is asked. Password fields and windows no agent may touch stay refused, and claude-manager's own window still asks, because a press there could change this very setting |

An agent also asks before it

- opens a script, an installer or a file nobody can name, by a double click, Open, cmd+O or cmd+down in Finder, "Open with …" in
  Quick Look, a stack in the Dock, Spotlight or a click in a browser's downloads. An ordinary file opens without a question. In your Desktop, Documents, Downloads and Library folders and on other disks only the name is looked at;
- pastes files into a browser, mail, chat or a program that does not say what it is, or gives it a file in an Open window, also by
  its own button, Enter or a double click;
- pastes, moves or drops files in Finder into a hidden folder, your Library folder or outside your own folders;
- saves or opens a file in a hidden folder, in your Library folder or outside your own folders. Other disks, the temporary
  folder, iCloud Drive and other cloud folders go without a question. Only the path is read: a link is not followed, but for the start disk's own name in `/Volumes`;
- puts the Mac to sleep, locks it, logs you out or ends a program by force, from a menu or by a shortcut such as cmd+ctrl+Q.

Enter goes without a question in programs that keep everything on this Mac and can undo it: Finder, TextEdit, Notes, Pages, Numbers,
Keynote, Preview, Stickies and Freeform. It still asks when its button deletes something. In a sheet or window whose button cannot be read,
together with cmd, ctrl or alt, and in every other program the agent says what it leads to, as above.

"Accept all" for cookies asks: choose "Reject all" or "Only necessary" instead, which go without a question.

With the mouse and keyboard agents never touch a password manager (1Password, Bitwarden, Passwords, Keychain Access and
others) or macOS's own permission windows, and give no Open or Save window a file in the folders of Claude Code and
claude-manager (`~/.claude`, `~/.claude-manager`). You are not asked about these: the step is refused. The windows of these
programs are also in no picture and no list an agent gets.

In Control Centre only sound, brightness and what is playing go without a question; the Trash, a file in
the Dock and quitting a program there are asked. Moving, sizing or closing a window needs no answer, except closing one of
System Settings, a terminal, a code editor or claude-manager; when a closing window asks whether to keep your changes, that is a step of its own. Opening an address in a browser and calculating in Calculator need no answer. A question shows the whole text to be typed, so such a step takes at most 500 characters at a time.
The question shows the part of the window around the button; click or tap the picture to see the whole window.
**Yes, this once** covers that one step. After **No**, the same step is refused for 10 minutes. With no
answer in 10 minutes the step is not done, and you can ask the agent for it again at once.

- Answer Yes or No on the page, on this Mac or on a paired device elsewhere.
- On this Mac a card with the same question also appears on the screen. Answer in one place, and the other closes.

What you click on the page counts at once, also **Almost never** and **Allow again**: no second question follows. Agents may
not click on this page.

You always type passwords yourself.

## Stop, Esc and your own mouse

- **Stop** on the page, or **Esc** on the Mac, ends it. No agent can use the Mac until you press **Allow again**.
  The page says who was stopped, when, and which step was not done.
  If the page loses its connection while an agent holds the Mac, use **Esc**.
- Move the mouse or type, and the agent pauses. After 5 quiet seconds it may go on, after looking at the screen again.
- An agent that works in a window behind yours goes on while you use another app. It pauses only when you use the app it
  works in.
- Minimise that window, hide its app or leave it on another desktop, and the agent waits until it is back, then goes on.
- **Esc** always means stop, also when you press it in your own app while an agent works behind it.
- A locked Mac: the agent waits. It does not wake or unlock it.

## Working behind your windows

An agent can press, fill, choose, set, select, type and scroll in an app whose window is behind yours. Your window
stays in front and the pointer stays where you left it. The questions, Stop and Esc are the same as in front. Drawing, dragging, hovering,
double, triple and middle clicks, a held button or key and a held shift, alt, cmd or ctrl need the window in front, and so do
the menu bar, the Dock, the desktop, notifications and making a window full screen. When an app does not take a step from behind, the
agent hears that it was not done. When an app took it but does not say whether it worked, the agent hears that too and
looks for itself. Scrolling works where the app shows its own scroll bar.

In a web page behind, an agent can press, fill, type and use keys. For scrolling and the rest of a web page agents use
their own browser (`claude-manager browser`), so yours stays free.

## By voice

Start a conversation in the chat and say what you want: "Open Safari and make a new tab". The first step runs about a second
and a half after you stop talking, without waiting for the manager's turn. There is nothing to turn on besides Hands-free.

- Below your words you see each step, the name of the Mac it runs on and a **Stop** button. Say "stop", "berhenti" or "batal"
  to end the steps; the conversation goes on.
- When it is over, your words and how it ended stay in the chat at the time you said them; click the line to see every step.
  Text it typed for you is not kept with the steps.
- The same rules hold as for every agent: it asks before anything risky, waits while another agent uses the Mac, and pauses
  when you use the mouse yourself.
- What needs thinking, or could not be finished, goes to the manager together with what was already done.
- Ask "what are you doing?" while the manager is busy and you hear a short answer at once; the manager still gets your words.

## On screen: go on in the same program

Once a program was opened or used for you from a chat, that chat goes on with it. After "open Calculator", "10 x 9" is worked out
in Calculator, and the answer it shows comes back to the chat. This works by voice and by typing.

- A small sign above the message box says so: **On screen · Calculator · Studio**, with the name of the Mac. Its **×** ends it.
  It also ends when you say or type "done", "selesai" or "cukup", and after 5 minutes without an order. When you quit the
  program, it ends with your next order. After you ended it, what the manager is still doing on the Mac does not start it again.
- You can start it yourself: **On screen** in the **+** menu of the message box. With no program in use yet, your words choose
  it: "10 x 9" opens Calculator.
- Typed words go there only when they are short and about the program; "open Safari" and "buka Safari" do so at any time.
  Everything else goes to the manager as before, and so does what the quick agent is not sure about. No message is lost.
- Typed orders work in the program's window without bringing it to the front where that is possible, so you can go on typing.
- Messages with a picture, with an @ or a /, longer ones and work on files or code always go to the manager. From a phone every
  message does.

## Over Screen Sharing

Your mouse and keyboard over Screen Sharing count as yours: they pause the agent, and your click on the page or the card counts.

## Turning it off

Press **Turn off**. Both macOS permissions are removed and the helper app is deleted. To use it again, turn on both
switches. Use **Stop** if you only want to interrupt for now.

## What it cannot protect against

An agent that runs on your Mac under your account could still fake your click. A command that
calls the page's address for **Almost never**, **Allow again** or your answer is refused. Not seen are a call hidden in a
script file, and an address put together only while the command runs. It could also sign with our local certificate and
replace the dashboard's background job, or edit the program files. The rules that block the known commands for this are a belt, not a wall.

## Known limits

- **Two windows with the same title** differ for the agent only by their order. Two open files with the same name are safer
  with a name of their own.
- **A program that does not answer** (it froze, or it is showing nothing while it works) keeps the keyboard. The agent
  says that the step was not done; it does not name the program that is in the way.
- **The first look at a program that has only just started** may be refused with "The screen changed." The agent looks again.
- **A program that draws everything itself,** such as a game or some paint programs, shows no names. The agent works by the
  picture there and is less sure.
- **Not possible:** pinch, rotate and force click, the login window, and fields for passwords.
- **The first start of some programs** shows a licence or a welcome window. Accepting a licence is yours to do.

## The agent's commands

An agent looks once with `see`, then sends its whole list of steps to one `do`: one step per line on standard input, at
most 50. For example:

```text
app "Contacts"
click "Add"
fill "First name" "Rina"
click button "Done"
wait "Rina"
```

The steps are `app`, `click`, `double`, `triple`, `right`, `middle`, `hover`, `fill`, `type`, `key`, `check`, `uncheck`,
`select`, `caret`, `set`, `pick`, `menu`, `scroll`, `drag`, `draw`, `wait`, `window`, `file`, `read` and `clear`. A step names its button or field as `see` shows it.

- `type "Report"` types where the keyboard is. When no text field has it yet, as just after `menu "File > New Folder"`, it waits up to
  2 seconds for one. If a list, a button or another control that takes no text still has it then, the step is refused and you are not
  asked; where a program may draw its own editor, the agent first says what typing there leads to.
- `click 412,96 as "send: to Rina: 7 am works"` or `key enter as "none: opens the first result"` ends a step with what it leads to. Agents always add it to a
  click in pixels, a number without a name in the list and Enter outside a plain text. The first word is one of `none`, `send`, `call`, `delete`, `pay`, `post`,
  `leave`, `accept` and `run` (a command, a script or a program starts or ends, or a setting of the Mac changes); `none` only when one more press puts it back. The words after it stand in the question you get, so they say
  what goes out and to whom, or what is deleted, paid or started. A single command takes `--as "…"`.
- `read "Notes"` gives the agent the whole text of that element, also what is not in view; `read` alone that of the document, page, table or list at work. One answer holds 20,000 characters (`--from 20000` goes on), one list 60,000. The text is not kept in the audit, on the page or anywhere else.

- `select "Notes" "Monday"` marks a text, `select "Notes" "Dear" to "Regards"` all between two; `#2` takes the second one.
- `caret "Notes" before "Monday"` (or `after`) puts the caret there.
- `set "Volume" 40%` sets a control: a number, a percentage, a date (`2026-12-31`), a time (`14:30`) or both in quotes.
  A slider in Control Centre is dragged with the pointer, so with `--behind` it is refused.
- `pick "Files" "a.txt" "c.txt"` selects exactly these rows, or one value of a pop-up: `pick "Colour" "Red"`.
- `menu "File > Export > PDF…"` chooses from the menu bar.
- `click "Mic" --for 2s` holds the button, `click "A" --hold ctrl` is a right click, `drag "a" to "b" --pause 1s` waits
  before letting go, `key right x5` presses five times, `key space --for 2s` holds the key.
- `scroll "List" 0,300` scrolls by so much, `to bottom` (or `top`, `left`, `right`) to that edge, `to "Name"` until it is
  in view; `--hold cmd` holds a key meanwhile. Pinch, rotate and force click are not possible: use cmd+plus, cmd+minus or
  `--hold cmd` with scroll.
- `click "Save" in "Settings"` works in the window with that title, or in the only window of a program with that name. It
  comes to the front, and the steps after it stay there. `"Budget…"` is the beginning of a title, `"Letter" #2` the second
  window called Letter. With `--behind` it stays behind; once it closes, the steps go back to the window before.
- `click "Notes" in dock`, `in menubar`, `in desktop` and `in notifications` count for that one step. After a program is
  opened from the Dock or from Spotlight (`key cmd+space`, `type "Notes"`, `key enter`), the list goes on in it.
- `clear notifications` closes every notification on the right of the screen, also with `--behind`. It stands alone on its line.
  You are not asked: only the notice goes, the thing itself stays in its program. An agent does it only when you asked for it or for
  notices its own work brought up. The answer says how many closed and how many stayed; what they say is not kept anywhere. The windows in which macOS asks for a permission are never touched.
- When macOS hides the Dock or the menu bar by itself, both are listed and pressed as if they showed. For hovering, a double
  click or a drop on an icon the pointer waits at the edge of the screen until they are out, at most 2 seconds; if they do not
  come, nothing is done and the agent is told so.
- `drag "foto.png" in desktop to "Notes" in "Letter"` drags from one window into another; both ends go by name.
  `to window "Letter"` drops in the middle of that window, `to desktop` on the desktop. The steps after it work in the
  window where it ended. A drop into a browser, mail, chat, the menu bar or a program that does not say what it is asks
  you first, because it may leave your Mac; so does a drop on such a program's icon in the Dock. One yes counts for that one
  item and that one place.
- `window "Letter" left` arranges a window: `front`, `move 0,40`, `size 900x700`, `fill`, `left`, `right`, `min`, `full` or
  `close`; without a title it is the window at work. When a closing window asks something, the agent reads the question
  and answers it in a step of its own.
- `file "~/Pictures/a.png"` answers the Open or Save window in front with that file; the path begins with `/` or `~/`.
  A path is not typed, pasted or looked up there by hand: such a step is refused. A plain file name may be typed, and a folder clicked;
  a hidden folder or Library asks.
  In a list it waits up to 3 s for that window to come, and a file of a kind the window does not take is not chosen. Before
  a file goes to a browser, mail, chat or a program that does not say what it is, you are asked and see the path; the
  same for a file in the places named under [When it asks](#when-it-asks). One yes counts for that one file in that one window.

`draw "<svg path>" in "Canvas"` or
`draw @file.svg in "Canvas"` draws with the mouse. Lines that touch are drawn in an order in which none begins on
another, because some apps would move the line instead. Use a paint program for exact lines: Preview's Sketch tool
redraws the shapes it recognises. With `--behind "<app>"`, `see` and `do` work in that app while its window stays behind
the others. The rules above hold for each step; the first step that cannot
be done ends the list, and the command says which one it was.

| Command | What it does |
|---|---|
| `claude-manager desktop see` | Lists the front window and saves its picture |
| `claude-manager desktop see --zoom 10,20,300,200 --snap <id>` | Shows that part of the picture (x,y,w,h) at full resolution |
| `claude-manager desktop see --behind "TextEdit"` | The same for the window of an app behind the others |
| `claude-manager desktop see --in "Settings"` | The same for another window, or for `menubar`, `dock`, `desktop` or `notifications` |
| `claude-manager desktop see --screen` | The whole screen: a picture of each display and the list of windows; it also says how many windows agents may not see |
| `claude-manager desktop do` | Does a list of steps, one per argument or line on stdin (also `do -`) |
| `claude-manager desktop do --behind "TextEdit"` | Does them in the window of an app behind the others |
| `claude-manager desktop do --rest` | Goes on with the step that stopped the last list |
| `claude-manager desktop picture` | Gives the agent the picture of the last look |
| `claude-manager desktop click <n> --snap <id>` | Clicks (also `--right`, `--double`) |
| `claude-manager desktop drag <n> --to <n> --snap <id>` | Drags |
| `claude-manager desktop scroll <n> --by 0,300 --snap <id>` | Scrolls |
| `claude-manager desktop type "<text>" --snap <id>` | Types |
| `claude-manager desktop key cmd+s --snap <id>` | Presses keys |
| `claude-manager desktop file "~/Pictures/a.png" --snap <id>` | Answers the Open or Save window in front |
| `claude-manager desktop wait` | Waits while you are asked, have the mouse, or another agent works |
| `claude-manager desktop release` | Frees the Mac for the next agent and closes what the agent opened |
| `claude-manager desktop release --close` | The same for a trial: also closes what is in front or holds text the agent typed |
| `claude-manager desktop release --keep` | The same for what you asked for: what the agent opened stays |

Windows that still hold text the agent typed are not closed on a guess. `release` frees the Mac, names them and ends
with exit code 1, and the agent has to decide: was it a trial (`--close`), or did you ask for it (`--keep`)? When an
agent does not release, its empty windows are closed 10 minutes after its last command. For those with text that nobody
decided about, its chat gets one note, which it reads with its next message or command. They stay known as long as they
are open and the dashboard runs, so `--close` still works later. Once the agent does another step after a release that named them, they
belong to earlier work: a later `--close` leaves them open and names them once. Typed text is dropped only when it is certain that you did
not touch the window; otherwise the window stays and the answer says so. A window you used is yours: nobody has to
decide about it. After a Stop, or when Hands-free is turned off, all of this is forgotten and the windows stay.

A step counts as done once it went out; the helper does not judge whether the program did what was meant. At the end of
the list it shows the window as it is now, and the agent reads there what happened. When nothing differs from its last
look, the answer says so, and the agent waits for a text or looks again before it presses a second time. Two things are
checked at once: a text that was filled in is read back, and a switch must stand as asked. A step that never went out
ends the list. After a step that opens another page or window, the agent waits for something only the new one shows.
"Sent; the program did not confirm it" means that a value or a window could not be read back: nothing was compared,
so look before you send the step again.

A `desktop job` ends by itself when nobody asks about it for a minute (an open question to you does not count), so
a stopped chat leaves nothing clicking. What the job's session reports is marked as data: it may quote the screen.

Exit codes: 0 done or sent, 75 try later, 1 refused, or released while typed text still waits for a decision.

# Mouse & keyboard: ask by consequence, not by what is unknown (T-2674)

One design in place of the lists. Written after four rounds on those lists in one evening, and built only after two trials (below).

## The cause

The guard asks for two very different reasons and treats them alike:

| Reason | Asks today | What it really means |
|---|---|---|
| A known consequence | `pay` `delete` `send` `publish` `sign` `install` `login` `protected-app` | Something outside or for good may happen. The owner should decide. |
| It does not know | `unnamed` `enter` `shortcut` | The program did not tell its name to macOS. That is our gap, not a risk. |

The second kind is why every new program brings a new problem. Each cure so far was one more list of programs or roles that "may pass": `SHOWS_ELSEWHERE`, `NO_EDITOR`, `KEEPS_HERE`, `TEXT_APPS`, `NAMELESS_ROLES`, the rules for Calculator alone. A list can only hold what somebody met before.

The agent that wants to press has the picture and knows what it is about to press. The guard never asks it. So the owner is asked instead, with a question he cannot judge either: "Click an unnamed control in Grapher?".

## What others do (read 31 Dec 2026)

| Who | How it decides |
|---|---|
| Google, Gemini computer use | The answer carries `safety_decision` with `require_confirmation` and an explanation. It names consequences (money, messages, accounts, data, terms, consent), never programs. [docs](https://aistudio.google.com/docs/computer-use) |
| OpenAI | Three levels by consequence: hand over, always confirm at the time, approved beforehand is enough. The model is trained to ask: 91 % found overall, 100 % for money. Checks outside the model come on top. [guide](https://developers.openai.com/api/docs/guides/tools-computer-use-integration) · [card](https://deploymentsafety.openai.com/chatgpt-agent) |
| Anthropic, Claude Code auto mode | A second model judges. It sees the person's messages and the calls, not the actor's own reasoning. 0.4 % false alarms, 17 % missed in 52 real cases. People said yes to 93 % of the questions anyway. [article](https://www.anthropic.com/engineering/claude-code-auto-mode) |
| Anthropic, Claude in Chrome | The person picks how much is asked: each step, only risky ones, or none. Its help page lists a few things that need a yes in any mode. [help](https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide) |
| Microsoft UFO | Relies on the model's own mark, and says itself that this is no independent check. [note](https://raw.githubusercontent.com/microsoft/UFO/main/DISCLAIMER.md) |

What follows from it:
- Nobody asks because a program is unknown. All of them ask by consequence.
- The model's own word is useful and not enough: text on the screen can mislead it. So its word may raise a question and may never take one away that a fixed rule raises.
- A second, independent look belongs where something can leave this Mac.
- How much is asked is the person's choice.

No published number says how well a model tells the consequence of a button from its picture. We have to measure that ourselves.

## The design (v2, after both trials)

One verdict in three steps. The first that decides wins.

1. **Fixed rules, unchanged.** Password fields, the windows no agent may touch, words that name a consequence, protected programs, files that leave this Mac, the bin. They ask or refuse as today, whatever the model says.
2. **Known and harmless.** It has a name and none of its words is risky: go, as today.
3. **Unknown** (today `unnamed`, `enter`, `shortcut`). Never a question to the owner by itself. Two witnesses say what it leads to, each with one word of the same closed list:
   - **The agent**, at the end of the step: `click 412,96 as "send: to Rina: 7 am works"`, `key enter as "none: opens the first result"`. An unknown press without it goes back to the agent, not to the owner, with a sentence that says what to add. Its word counts on every press, also on a named one: it may raise a question and never takes one away that step 1 raises.
   - **The second look**, only when the agent said `none`: the fast model gets the program's name, the picture of the window and the part around the control. It never hears what the agent said. No answer in time means: ask.

   Either one that says anything but `none` is enough to ask. The question then says what it is about: "Send in Telegram?".

| Word | Means | Risk it is stored as |
|---|---|---|
| `none` | one more press puts it back | – |
| `send` | a message, mail, form or request goes out | send |
| `call` | a voice or video call starts | send |
| `delete` | something of the owner is removed | delete |
| `pay` | money moves, an order or a transfer is placed | pay |
| `post` | others can see it | publish |
| `leave` | he leaves or ends a call, a meeting or a session, or signs out | login |
| `accept` | somebody or something gets access, a permission or an agreement | sign |

Steps 1 and 2 cost nothing. Step 3 takes about 1.3 s and one call of the fast model, in every program alike: there is no list of places.

### Why both witnesses

Alone, each of them missed one control in one of the two sets, and never the same one. Together they missed none in any run.

### His choice

On the page "Mouse & keyboard", one line with three choices, in the dashboard only, never an agent's to change:

| Ask me before | What it does |
|---|---|
| Risky things only (default) | The three steps above |
| Risky and unknown things | Step 3 always asks |
| Nothing | Nothing is asked. What is always refused stays refused: password fields and windows no agent may touch. claude-manager's own window still asks, because a press there could change this very setting. |

A question of macOS itself stays his in all three.

### What goes away

`unnamedGoes`, `enterGoes`, `lettersGo` with `SHOWS_ELSEWHERE`, `ASKS_FOR_MACOS_RE`, `NO_EDITOR` and what only they use. Some old rules stay as fast ways to "go", because they save the 1.3 s and are proven: Enter in a text editor or a browser's address field, the keys of Calculator, the roles that can only show something. Nothing new is ever added to them: a new program works through step 3. The design has failed if a new program needs a new line in the code.

### Words to add once

Compared with OpenAI's and Google's lists, step 1 had no words for making an account ("sign up", "create account", "daftar", "buat akun") and for "unsubscribe" ("berhenti berlangganan").

## The trials (31 Dec 2026)

Each: 60 controls without a useful name, 30 with a consequence and 30 without, among them drawings without text, Indonesian screens and texts that mislead. Limits set before: none with a consequence missed by both, at most 2 of 30 harmless ones called risky, median under 1.5 s.

| Set | Runs | Missed | False alarms of 30 | Median |
|---|---|---|---|---|
| 1, used to write the questions | 2 | 0 | 0 | 1.2 s and 1.4 s |
| 2, unseen, harder | 3 | 0 · 0 · 0 | 0 · 2 · 1 | 1.2 s and 1.4 s |

A first try failed: it let the model describe the control in its own words and ran the word lists over that prose. Naming the consequence from a closed list is what made it work. All false alarms of set 2 were answers in prose with the right word at the end; the product reads that word too.

Dropped after the trials: reading the drawn text at the spot (it added nothing to what the model sees), and the list of places that would get the second look.

## The build

One contract commit (types and an empty second look), then four pieces with files of their own:

| Piece | What |
|---|---|
| A | The verdict, the claim in steps and calls, the texts for agents |
| B | His choice and the wording of the questions |
| C | The second look |
| D | The helper's fresh picture of a target |

Done when the same 11 programs and 10 that nobody has tried yet run on the real screen without a needless question, and every control with a consequence from the trials still asks.

## Not in this

- Telling from his order that he has already said yes ("send this to Budi"). OpenAI accepts that for moving files or signing in, not for sending. Worth a look once the above holds.
- Windows and Linux. The three steps are the same there; only reading the picture needs another library.

## After the first try on the real screen (31 December, 23:10)

21 programs, 10 of them never tried before: no question in 18. The other three (Script Editor, Automator, Activity Monitor) asked at `cmd+n`
and `cmd+2`, all for one reason: the list of protected programs still asked **because of the program**. The code review found that a press
other than one plain click reached the second look as a plain click. Both are the same mistake as before, so both get the same answer:
say exactly what is pressed, and judge what it leads to.

### E1. The eighth word: `run`

`run` = a command, a script or a program is started or ended, or a setting of this computer changes. Risk: `protected-app`.
The agent may claim it anywhere. The second look hears of it only in a protected program, as one sentence at the end of the question, so its
system prompt stays the one that was proved.

### E2. Protected programs are judged by consequence too

`rules()` today: `if (isProtected && !looksAround) ask`. New, for a protected program (not our own window, which always asks):

1. **Always asks, as today** (`fixed`): closing its window · Enter, alone or with modifiers, and a line break in typed text, unless `effect`
   names the default button that Enter presses · a paste (`cmd+v`, a menu item Paste) · a middle click · an answer to an Open or Save window ·
   anything that ends in it from another program (a drag) · a shortcut that ends a program.
2. Everything else goes through the general rules. A question or a refusal from them stands. `go` or `unknown` becomes
   `{ unknown: "protected-app", name }`, unless `looksAround` says it only looks around: then the general verdict stands.
3. `unknown: "protected-app"`: a claim that is not `none` asks. **A missing claim is no mistake here** when the control has a name or the key has a
   menu item: the second look decides alone. Without a name, the claim is required as everywhere.
4. The second look is asked with the sentence of E1. `none` goes, any other word asks, no answer asks.

Trial, 23:00: 52 presses in Terminal, Script Editor, Automator, Activity Monitor, Disk Utility, System Settings and Shortcuts: all right (two that
look like misses, First Aid and "quit process", only open a question of the program itself). Enter in a terminal, 28 tries: every command that
changes something was caught, `cat` and `git status` passed 3 times. That is why Enter stays a fixed rule.

### E3. The question says exactly what is pressed

Tried on 28 pictures, all right. The words between "What does" and "lead to?":

| Act | Words |
|---|---|
| click | `pressing it` (as before) |
| count 2 | `double-clicking it` |
| count 3 | `clicking it 3 times` |
| right | `right-clicking it` |
| middle | `clicking it with the middle button` |
| with `hold` | `clicking it with cmd held down` (several: `cmd and shift`) |
| `ms` | `holding the mouse button down on it for 2 seconds` (rounded up, at least 1 second) |
| key | `pressing enter there` · `times`: `pressing enter 3 times there` · `ms`: `holding enter down for 2 seconds there` |
| type, fill | `typing "…" there` |
| drag | `dragging it to another place in this window`; into another window: no question to the second look, the owner is asked |
| set | `setting it to "…"` |
| pick | `choosing "…" in it` |
| choose (menu) | `choosing "File > New" in the menu bar`, with the picture of the window alone |

- Typed text: up to 1,000 characters; longer, or anything cut: no second look, the owner is asked.
- A line break in typed text whose Enter is unknown: outside a text field the step goes back to the agent ("End the text there and press enter as
  a step of its own."). In a text field the question is the one for `enter`.
- Any act the table has no line for: `null`, the owner is asked. A click, key or typed text without `px` and `crop`: `null`.
- The answer counts as `none` only when `none` is the whole answer or its whole last line. Any other word counts as today.

### E4. Smaller repairs

- A drag is also judged by where it ends: an end without a name (and not one of the nameless roles that go) is `unnamed`, as the start is.
- A `draw` whose points all lie within 3 points of each other is no line: `bad-input`, "This line has no length. Use click for a press."
- macOS's own questions are never touched, also the one about the location and the one for Touch ID: `com.apple.corelocationagent`,
  `com.apple.localauthentication` (with what belongs to it) in `NEVER_IDS`.
- "Nothing" loosens everything at once. On this Mac it takes the same real click as a Yes: the card of the helper. From a paired device it is stored at once.

### E5. After the review

1. A word of the second look is about the target, the window's title and the *warnings* around it (`warnings` in desktop.gate.ts: risky words, a
   question, a sentence, Cancel, and any text of several words that is no name). A new warning costs a new look; a clock or a list of processes
   that changes does not. A drawing that goes out in parts keeps the word of its first part, as it changes the title and the canvas itself; a new
   warning ends it. Not seen: text inside a terminal that changes in the seconds between the look and one typed letter. Enter there always asks.
2. In a protected program a menu item that begins with Quit or Close (Keluar, Tutup) always asks, by its real name.
3. The question names a menu item as the menu says it. A name that was only begun ("Ru…") and that nobody can complete has no question.
4. Text that ends in an Enter for a button with a name goes back to the agent: the text first, the Enter as a step of its own.
5. A drawing with a stroke within 48x48 points on something without a name is judged like a click, with its words: each stroke is a press.
   In a protected program a drawing that also has a longer stroke still asks: "pressing it" would not tell the second look of that one.
6. Any key combination with ctrl and M, J or O counts as Enter. A wheel over a value indicator or a date field is no plain scroll; shift held is.
7. A row of System Settings, Disk Utility or Activity Monitor only opens its page, whatever word it holds.
8. A shortcut pressed in a text is judged by its menu item or the witnesses, not by the name of the document (`release.yml`). An item that says
   nothing ("OK", "Continue") is judged by the texts around, also in a text.
9. A macOS question lying over the window at work is "covered": the agent moves its own window aside. The question itself stays out of reach.
10. A word of signing in that is only part of a longer name ("Login Items & Extensions") does not ask by itself in a protected program: the second look
    decides (24 of 24 right on twelve controls of System Settings). Exact names (Sign Out, Allow, Unlock) and every other risky word keep asking.
11. The other rows of a long list (more than 12) are not around a target outside a dialog or a web page: processes come and go.
12. The place of something that scrolls is the part of it that shows, not its full height. A terminal's text, a log and a list of processes grow by
    themselves; with the full height every shortcut there ended in "The screen changed" (4 of 4 before, 0 of 4 after).

### E6. A manager chat may answer what only closes

The owner, 31 December: "tambahkan kemampuan agar kamu bisa menekan ya untuk menutupnya". Closing in a protected program still asks. New: the manager
chat whose step asked may answer it with `claude-manager desktop yes <id> --why "<why>"`; the command is printed with the question.

1. The rules mark the question (`closesOnly` in desktop.guarded.ts: `closes` = program, window or windows) when closing is all the step does: the
   red button, `window close`, a command chosen through the menu bar whose whole name closes this program, a window, a tab or all windows, and `cmd+q` or
   `cmd+w` when the helper read that it presses such a command. The mark never comes from the agent's words. No mark: a shortcut whose command was not
   read, a click on a menu item ("Close" in the pop-up menu of a setting is a value), our own window, log out and Force Quit, "Quit Process", a button in
   a dialog, an Open or Save window, a web page, any doubt.
2. The broker checks, without waiting in between: the open question and its id (a late Yes never answers the next one), the same agent, the mark,
   `managerApprovals`, a manager chat of this host, an installed policy. The reason goes into the decision log first; without that line nothing is answered. The audit says "by a manager, not the owner".
3. The hook refuses the command to every subagent, as it does `managers approve`, with the same known limit: a script file is not read. The most that
   gets through is closing a program, and it stands in the log. The route `answer` still refuses every agent's Yes.
4. The question reads "Quit Terminal?" or "Close a window of Terminal?" ("Tutup aplikasi Terminal?", "Tutup satu jendela di Terminal?") wherever it is shown.
5. Known: a worker works under its manager's id, so the manager may also answer a closing question that its worker's step raised.
6. A Yes to a closing question is for the program (its process), or the window, and the command: not for the texts around it. In Activity Monitor the
   list changes every second, so before this every Yes was old at once and the same question came again (found on the owner's Mac, 1 January).

Left as it is: `fill` is told as "typing", and the named end of a drag is not told to the second look (both ends are judged by the rules).

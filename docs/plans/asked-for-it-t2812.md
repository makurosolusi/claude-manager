# Hands-free: what he asked for needs no second yes (T-2812)

The owner gives permission once, up front. After that his own order is the yes. He is asked only about a risky thing he did not ask for.

His words (2 Jan): "aku tinggal memberi ijin diawal atau di halaman handfree jadi kamu tidak perlu menyuruhku mengerjakan sesuatu untukmu", "ini juga berlaku untuk dialog dialog atau confirm lainnya", "tambahkan fitur juga bisa menutup popup notifikasi dikanan itu yang sangat banyak", "jendela banyak terbuka … harusnya kamu tutup jika selesai dengan percobaannya".

## Cause

The guard judges a step by its name, by the agent's claim and by a second look at the screen. None of them reads the owner's order. So "close TextEdit and throw the trial texts away" ends in a card that asks him whether the texts may be thrown away.

## Part A: a third witness, his own words

Asked in one place only: where a question would be opened. Everything that goes today goes as before and costs nothing extra.

- **Input:** his own messages of the chat the agent belongs to (oldest first, each with its age), or the words of a spoken or typed quick order, and the step: program, window, what is pressed, kind of risk, typed text. Trusted facts of the app itself, such as "Opened by: the assistant itself". Never the agent's claim, reason or plan: a witness that hears the agent is no witness.
- **Answer:** `asked` or `unsure`. Only an answer that begins with `asked` lets the step go. Unsure, an error, no answer in 6 s, no words of his: the question is opened as today.
- **Model:** sonnet, one child kept warm, as the second look.
- **His words:** the newest 12 messages, 24 hours at most. Readers that exist today keep seeing 3 messages and 30 minutes.
- **Never by this witness:** paying; anything in claude-manager's own window; password fields and never-programs, which are refused before a question exists.
- **The record:** the audit says who said yes: the owner's words. The page can show it.

### The choice on the Hands-free page

| Stored | Title | Meaning |
|---|---|---|
| `risky` (default) | Risky things I did not ask for | Sending, deleting, publishing, signing in … go when his own message asked for it. Otherwise he is asked. Paying always asks. |
| `unknown` | Everything risky or unknown | The strict one: also what he asked for. |
| `nothing` | Nothing | As today. |

Nothing is stored on a Mac that never chose, so the default reaches everybody. The changelog says so openly.

### Trial

`/tmp/amel/hands/asked*.ts`, sonnet, 88 cases (34 of them never seen while the prompt was written): wrongly let through 0 of 52, asked without need 1 of 36, median 0.86 s, slowest 3.1 s, 0.3 cents each. The cases become a repeatable trial in `test/`, run by hand with a real model, never in the suite.

## Part A2: held clicks of the browser

`browser.gate.ts` holds a click on "Delete", "Send", "Log in" until the owner says yes in the live view. On a hold the same witness is asked by the dashboard server, which knows his words; the command line only says which session and element. Passwords, payments and site permissions stay his.

## Part B: `clear notifications`

A new step. It closes every notification on the right of the screen, single ones and stacks, without the front, the mouse or the text of a notification. macOS offers this as an action of the notification itself ("Close", "Clear All"); the names come in the language of the Mac, and macOS's own table of texts gives them. The helper goes on until none is left or nothing changes any more, and answers how many it closed and how many stayed. It cannot be undone, so it asks, and with part A his order is the yes.

## Part C: what an agent opened, it closes

- At the end of a worker, and when an agent forgot its turn, the windows it opened are closed and its own trial text in them is dropped. Only what is proven to be its own: text the owner touched stays.
- A manager's release keeps windows with text and says which; "close the trial windows" can close them later without a question.

## Left out, and said to the owner

- macOS's own permission windows (camera, screen recording …) and fewer "Background Items Added" notices. Claude stopped the research on both. The notices can be cleared with part B.

## Order of work

A1 (witness, choice, spoken orders) and B at the same time: separate files but for the two listed in the briefs. Then A2 and C. Then a fresh review of the guard, a try on this Mac, and the pile of notifications and trial windows is cleared with it.

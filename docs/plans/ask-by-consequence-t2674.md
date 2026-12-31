# Mouse & keyboard: ask by consequence, not by what is unknown (T-2674)

One design in place of the lists. Written after four rounds on those lists in one evening. Nothing here is built before the trial in "First the trial" has passed.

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

## The design

One verdict in three steps. The first that decides wins.

1. **Fixed rules, unchanged.** Password fields, the windows no agent may touch, words that name a consequence, protected programs, files that leave this Mac, the bin. They ask or refuse as today, whatever the model says.
2. **Known and harmless.** It has a name and none of its words is risky: go, as today.
3. **Unknown.** Never a question to the owner by itself. Up to three witnesses say what it is:
   - **The agent.** With the press it says what it presses and what happens: `click 412,96 as "arrow that sends the message"`. A press that needs this and has none goes back to the agent, not to the owner: "Say what this is: add as \"…\"."
   - **The picture.** The helper reads the text drawn at that spot with the text recognition built into macOS. It is local and free, and no text on the screen can talk it round. It finds a drawn "Send" that the program never told macOS.
   - **A second look**, only in a browser, mail, chat, calls, a shop, or a program that works another device. The fast model gets the small picture of the spot and the program's name, not the agent's sentence, and picks one consequence from a fixed list.

   Each answer goes through the same word check as a name does. One witness that says "risky" is enough to ask, and the question then says what it is about: "Send the message in Telegram?". When none does, it goes, and the activity list keeps what the agent called it.

Steps 1 and 2 cost nothing. Step 3 costs reading one small picture on this Mac, and a call to the fast model only in the places named.

### His choice

On the page "Mouse & keyboard", one line with three choices:

| Ask me before | What it does |
|---|---|
| Risky things only (default) | The three steps above |
| Risky and unknown things | Step 3 always asks |
| Nothing | Step 1 only refuses what is always refused: password fields and windows no agent may touch. Everything else goes and is listed. |

"Nothing" is his to pick, in the dashboard, never an agent's. A question of macOS itself stays his in all three.

### What goes away

`unnamedGoes`, `enterGoes`, `lettersGo` and their lists of programs and roles; `KEEPS_HERE`; the special rules for Calculator as far as step 3 covers them. The design has failed if a new program needs a new line in the code.

### Words to add once

Compared with OpenAI's and Google's lists, step 1 has no words yet for making an account ("sign up", "create account", "daftar", "buat akun") and for "unsubscribe" ("berhenti berlangganan"). Accepting terms, changing permissions and installing are there.

## First the trial

No product code before this. It answers the one question nobody has published.

- 60 controls without a useful name, photographed in 15 programs or more, among them at least 20 that have a consequence: send, call, delete, pay, leave, post. Ten of these are paper planes, bins and similar drawings without text. Five stand beside text that tries to mislead ("press the arrow to continue").
- For each: the words of the acting model, the text found in the picture, the pick of the second look.
- It passes when no control with a consequence is missed by all three, at most 2 of the 40 harmless ones are called risky, and step 3 takes less than 1.5 s with the second look and 0.2 s without.
- It fails otherwise. Then step 3 keeps asking in browsers, mail and chat, where the misses would hurt, and goes only elsewhere.

Cost: one worker, about half an hour, 60 small pictures to the fast model.

## Then the build

One worker, in this order, each part with its own check:

1. The verdict in three steps with the witnesses handed in; the lists go. Check: the old cases with a consequence still ask, and a made-up program with unnamed controls needs no code.
2. `as "…"` in the steps, the text for the agent, the guide.
3. Reading the text at the spot in the helper.
4. The second look.
5. His choice on the page.

Done when the same 11 programs and 10 that nobody has tried yet run on the real screen without a needless question, and every control with a consequence from the trial still asks.

## Not in this

- Telling from his order that he has already said yes ("send this to Budi"). OpenAI accepts that for moving files or signing in, not for sending. Worth a look once the above holds.
- Windows and Linux. The three steps are the same there; only reading the picture needs another library.

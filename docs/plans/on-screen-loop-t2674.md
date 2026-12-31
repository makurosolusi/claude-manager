# Look, compare, try another way (T-2674)

Decided 31 Dec 2026. Replaces "one repair per program" for the quick agent (words that become mouse and keyboard steps).

## The one cause behind the failures

1. **It works blind.** It knows a program only by the list of names the program gives about itself. Every program does that differently: some leave things out, some give a wrong place, some give no name.
2. **It believes what it sent.** A step that went out counts as done. Nobody compares the screen with his words, and one step that fails ends the order.
3. **The guard asks when something is unknown**, not when something is risky.

So each new program brought a new failure, and each failure its own repair.

## The proof (31 Dec, real Mac, real quick model, 11 programs no test of ours had used)

| How it works | Right | Said "done" though wrong | Mean time |
| --- | --- | --- | --- |
| A: as it was | 2 of 11 | 3 | 8.1 s |
| B: always looks again, compares, tries another way | 4 of 11 | 0 | |
| C: B, and it sees the picture and may use a place in it | 8 of 11 | 0 | 7.4 s |

The three that C did not do all stopped at a question to the owner about something harmless: a tab in Activity Monitor, an unnamed pop-up in Digital Color Meter, letters typed in Grapher. Nothing was repaired for any program. The trial script is `scripts/quick.programs.ts` (from `/tmp/claude/loop/trial.ts`); its programs are for measuring only. **Never add a rule for a program because it fails there.**

## Part 1: the loop (server and prompt)

- After each list of steps the screen is always read again, with a picture, and the model compares it with his words. It ends with `DONE`, `SAY <sentence>` or `PASS`, or goes on with other steps. `LOOK` stays valid and means nothing more than "nothing to add".
- `DONE`, `SAY` or `LOOK` in the same answer as steps are dropped: the look comes first.
- A step that failed is told to the model with its reason, and the order goes on. These end the order as before, because no other way may be tried: `off`, `unsupported`, `permission`, `locked`, `busy`, `paused`, `asking`, `stopped`, `secure`, `never`, `denied`, `helper`, `cancelled`.
- With a picture the model may use a place in it: `click 300,200`, `double 300,200`, `right 300,200`, `drag 300,200 to 400,250`. A place belongs to the picture it was read from (its snap). Without a picture places are refused as today.
- A place needs the program in front. While the order works behind the page he types in, a list with a place brings the program to the front, does nothing else, and the model gets the new picture and "Not done: … Why: it was behind; it is in front now, use this picture".
- The first question stays as it is, without a picture: the first move must not get slower.
- At most 7 answers for one order. The same step that failed twice with the same reason is not sent a third time: the order goes to the manager.
- The first text may take 2.5 s without a picture and 6 s with one. A question after the first list that ended as "failed" is asked once more before the order breaks off.
- New words from him while an order only waits for its check: when no step failed, the order counts as done and the new words start at once. With a failed step it goes on.

## Part 2: the guard asks by effect

An unknown thing is judged by what is around it and where it is, not asked because it is unknown.

- **A control without a name** goes when nothing risky stands around it (its context, help and id hold no word of deleting, sending, paying, logging in, ending or a question), and it is not in web content, a browser, a mail or a chat program. Else it asks as before.
- **Letters typed where no text field is known** go in a native program, as there a single letter does nothing that can't be undone. They ask as before in web content, browsers, mail and chat programs. A line break stays under the rule for Enter.
- **Activity Monitor** is not protected as a whole any more. What ends a process (Stop, Quit, Force Quit, in a button, a menu or a shortcut) asks.
- **Looking around in System Settings and Disk Utility** goes: a plain click on a row or a tab, scrolling, typing in the search field. Everything else there asks as before.
- Unchanged: password fields, password managers, permission windows, terminals, code editors, Script Editor, Automator, Shortcuts, Installer, our own window, deleting, sending, paying, logging in, files that may leave the Mac.

# Desktop: an agent uses the mouse and keyboard of this Mac (T-2037)

Designed by the architect, decided by the manager on 2026-12-27. **Waiting for the owner. Nothing is built and nothing here has been measured.** Research: `docs/research/desktop-agents-newer-t2037.md`.

Marks: **[S]** = our inference, to be proven in a trial.

## What the owner asked
An agent that can move the mouse and type on the Mac he uses. He watches live, has a Stop button, and is asked before anything risky. He gives two macOS permissions once.

## Decisions
- **Our own small Swift helper**, "claude-manager Desktop.app", is the only holder of the two permissions (Accessibility, Screen Recording). It is hands, eyes and brake, nothing else, and never starts another program.
- **Rules, queue, questions and audit live in the dashboard** (TypeScript, covered by `bun test`).
- **Not inside our main program.** Child processes generally inherit the permissions of the app that started them, so every agent shell could get them [S]. A Bun program with the permissions can also be made to run any script through `BUN_BE_BUN`, which has no switch (`scripts/build.ts:86`). Bun also calls its FFI experimental.
- **Not cua-driver or Peekaboo.** Both open a second road that skips our rules. cua-driver is pre-release and its "yield to the person" work is not merged. Reconsider it, behind the same helper and rules, if trial T1, T3 or T4 fails, or if working in the background in many apps becomes a must.
- **Off until the owner turns it on.** An agent can never turn it on.
- **Yes and Stop also work from a paired phone** (manager's choice; easy to reverse).
- **The model gets only the window in use**, not the whole screen; the owner sees the whole screen (manager's choice; easy to reverse).
- **macOS only** for now. Windows and Linux say so.

| | Bun FFI | Own Swift helper | cua-driver | Peekaboo |
|---|---|---|---|---|
| Work | Medium | Medium, compiled on a Mac | Small, then chasing releases | Medium |
| Main risk | Experimental; `BUN_BE_BUN` | We maintain the input code | Pre-release, near-daily changes | No takeover detection found |
| Background work | Partly | Partly | Best | Partly |
| Permission holder | Copy of our program | Our helper | Its app, or the host app | Its app |
| If the project stops | No effect | No effect | Stuck on an old version | Same |

Memory use is unknown for all four; T4 measures ours.

## How it works
- **Agent:** `claude-manager desktop see|click|type|key|scroll|drag|wait|release`, over HTTP to the dashboard.
- **Dashboard:** holds the lock, rules, questions, audit and live picture.
- **Helper:** LaunchAgent `dev.claude-manager.desktop`, starts on use, stops when idle. Socket mode 0600; accepts only the pid of the dashboard service.
- **Install:** compiled once on a Mac and embedded, because releases are built on Linux. Signed with the local certificate and hardened runtime when the feature is turned on. Replaced only when its own version changes, so most updates leave the permissions alone.

```ts
Config  = { desktop: { enabled: boolean } }            // default false
Snap    = { id, app, bundleId, windowId, display:{id,x,y,w,h,pxW,pxH}, nodes: Node[], image? }
Node    = { ref, role, name, frame, secure }           // about 64 nodes
Act     = { snap, ref? , px?:[x,y], verb, text?, keys? }
Result  = { ok } | { held: Ask } | { refused: Reason, message, typed?: number }
Ask     = { id, verb, target, app, crop, until, answer: null|"yes"|"no" }
State   = off|needs-grant|ready|working|paused|asking|stopped|locked
```

Lock and questions stay in memory. A dashboard restart frees the lock and cancels the question; no data migration.

One click:
1. `see`: the helper reads the elements, blacks out password fields and returns a Snap.
2. `click --ref 12`: the dashboard checks lock and state, then the rules say go, ask or refuse.
3. The helper checks the front app, window and element at that point again. Changed: `refused: changed`, no click.
4. The helper notes the held button, sends the click marked as ours, and releases it.
5. The dashboard writes the audit line and sends a new picture to the agent and the page.

## Rules
Every caller passes them. A check that fails means **no action** (the Browser feature does the opposite, `src/browser/browser.gate.ts`).

1. Each action needs: feature on, both permissions, screen unlocked and awake, the agent holds the lock, not paused, no open question.
2. **Always ask:** pay, send, publish, delete, password or log in, install, sign. Extends `RISKY_RE`; matched against name, help text, menu and dialog text.
3. **Enter, newline and shortcuts** are judged by their effect: default button, menu command, send in a chat. Dragging to Trash is deleting.
4. **System Settings, Terminal-like apps and claude-manager:** ask. macOS permission dialogs, the question card and the Desktop page can never be clicked by an agent.
5. **Password fields** are not read and are black in every picture. The owner types them, or a saved secret is used after his yes.
6. **No clear name:** ask, with a crop. Text fields, scrolling, tabs and list rows pass.
7. **A yes** covers one action on the same target for 2 minutes.
8. **The answer must be proven to come from the owner.** On the Mac: the helper saw a physical click or key within 1 second in the front window that holds the dashboard. On a phone: a paired device. A plain local HTTP call is refused.
9. **Audit** every action, refusal and answer. Typed text is recorded by length only.

## What the owner sees
A Desktop page; same page on the phone. Final wording follows the product's own tone in English and Indonesian.

| State | On screen |
|---|---|
| Off | One sentence on what it does, [Turn on] |
| Needs permission | Two rows, each with [Open settings]; a row turns to "On" by itself |
| Wrong row turned on | "You turned on **claude-manager**. Desktop needs **claude-manager Desktop**, in the same list." Within 1 second, no button needed |
| Ready | "Ready. No agent is using it." |
| Working | Live picture, who is using the Mac, the current action, a large [Stop] |
| Paused | "You have the mouse. The agent is waiting." |
| Asking | "Click **Send** in Mail?", a crop, [Yes, this once] [No] |
| Stopped | [Allow again] |
| Locked | "The Mac is locked. The agent waits until you unlock it." |
| Queue | Who is next |
| Permission lost | Which one macOS turned off, [Open settings] |
| Windows, Linux | "Not available on this computer yet." |

Turn on, two permissions, done. Esc on the Mac means Stop.

## Cases
1. **Permission lost:** red row and one notification. The agent gets exit 75 and is told not to try another way. macOS 15 may ask for Screen Recording again about monthly; only the owner can click that.
2. **Owner moves the mouse:** pause at once, release buttons, stop typing, tell the agent how many letters arrived. After 5 quiet seconds it may continue but must `see` first. Something being dragged drops where it is.
3. **Locked, asleep, logged out:** no action, and the agent does not wake the screen.
4. **Question while he is on his phone:** card on the page and a Telegram link. No answer in 10 minutes counts as No, and the page keeps "Not done: Send".
5. **Crash:** the held button is noted before it is pressed; the restarted helper first releases it. Lost dashboard: release and stop.
6. **Instructions on the screen:** passed on as marked data. If the model still obeys, the rules hold; a harmless action may still happen.
7. **Unknown button:** ask with a picture.
8. **Two agents:** one lock, visible queue. Freed when done, when the session ends, or after 2 idle minutes.
9. **Two displays, Retina:** point = display origin + px × (points per pixel). Old Snap or changed layout: refused.
10. **Non-ASCII text:** Unicode in small pieces that never split a letter or emoji, then read back (not in password fields).
11. **Owner turns on the wrong row** (happened in the first trial, 2026-12-27): he picked "claude-manager", the name he knows, and the trial window only said "not active". Setup reads which switch macOS recorded, names it and the right one, and asks to turn off claude-manager, because every agent inherits its permissions. The helper lives in `~/Applications`: in the trial an app in `/tmp` was not found by macOS and its row was hidden.
12. **Going around the rules:** agent processes have no permission [S, T1]; the shell policy refuses `cliclick`, System Events scripts, `screencapture`, cua-driver, Peekaboo and touching the helper; refusals are audited.

**Honest limit of case 12:** the shell policy is a belt, not a wall. A program running as the same user can sign with our certificate (`docs/signing.md`). If Terminal already has Accessibility, so does an agent inside it.

## Stage 0: trials first
Throwaway code in a temporary folder outside the repo, about 250 lines. Limits are our proposal. The owner clicks two permissions for a trial app and removes it afterwards.

| | How | Fails when |
|---|---|---|
| T1 permission | Read both permissions in the helper and in an agent shell | The shell gets them too, or the helper cannot hold them |
| T2 update | Sign a new build, read again | Permission is gone |
| T3 brake | Tell our events from the owner's; time the pause and Esc | A third permission is needed, cannot tell them apart, over 100 ms, or his mouse stutters |
| T4 picture | Capture from the LaunchAgent; time and memory | Only wallpaper, or over 150 MB |
| T5 input | Click, drag, "é, 你好, emoji" in TextEdit; Retina, two displays if present; `kill -9` while dragging | Wrong spot, broken text, button held over 2 s |
| T6 names | Count unnamed buttons in 10 of his apps | Does not stop the plan; over 30% changes rule 6 |

## Build stages
Sizes are estimated lines. Each stage: `claude-manager test --changed`, `bunx tsc --noEmit`, a review, and a picture to the owner.

**Stage 1, watch only (~1,650).** Useful alone: he sees his Mac from his phone.
- Helper (~500): `native/desktop/{main,Capture,Grants,Socket}.swift`, `scripts/build.desktop.ts`; test that the source hash matches the embedded program.
- Install (~300): `src/desktop/desktop.{types,install,client}.ts`; `src/install/sign.local.ts`, `src/service/service.units.ts`.
- Server (~350): `src/server/desktop.{api,broker}.ts`.
- Page (~400): `src/web/pages/desktop.page.tsx`, `src/web/components/desktop.{setup,stage}.tsx`.
- Registration (~100), one owner: routes, features registry, doctor, config, docs, changelog.

`desktop.types.ts` first, the rest in parallel.

**Stage 2, act (~1,800).** Rules, brake and Stop ship together with acting, never apart.
- Helper (~600): `native/desktop/{Input,Tap,Tree,Held}.swift`.
- Rules (~500): `src/desktop/desktop.{gate,lock,audit}.ts`, a test per rule in both languages, failure = refuse.
- Command and policy (~350): `src/commands/desktop.command.ts`, `src/policy/desktop.outofband.ts`, `src/guide/guide.desktop.ts`.
- Server and page (~300): Stop, questions, proof of a physical click; test that a local HTTP "yes" is refused.
- Registration (~60).

**Stage 3, from afar (~250):** Telegram, history, queue view.

**Undo:** turn the feature off, unload the LaunchAgent, delete the helper folder. The leftover rows in macOS settings are his to remove.

## Risks
- **Asks too often** when many buttons have no name; T6 measures it before stage 2.
- **Judges wrong:** a risky button with a plain name ("OK", "Continue") may pass; dialog text helps but is not perfect.
- **Screen content goes to the model provider** as pictures of the window in use.
- **8 GB of memory:** unknown until T4.
- **A compiled program in the repo** can differ from its source; the hash test guards it. How to embed it is not checked yet.

## Found on the way: the Browser feature
By reading the code, not by trying it: `/api/session` gives the write token to any local caller, a call over HTTP counts as the owner's page (`src/server/access.guard.ts`), and no shell rule was found that keeps agents off it. So an agent could probably answer a held Browser question itself. A separate task; rule 8 keeps Desktop out of it.

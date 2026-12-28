# Mouse & keyboard

Agents can use the mouse and keyboard of your Mac, for apps that have no command or web way. You watch, you can stop them,
and they ask before risky steps. It is off until you turn it on. It needs a Mac with macOS 14 or newer.

## Turning it on

1. Open **Mouse & keyboard** in the menu and press **Turn on**.
2. Turn on two switches in macOS: **Accessibility** (to click and type) and **Screen Recording** (to see the window).
   The row in macOS is called "claude-manager", with the app's icon. The page shows **On** by itself.

macOS may later turn a permission off, or ask about Screen Recording again. The page and "Needs you" then say which one.

## What you see

- Who is using the Mac, what it is doing now, and who is next. One agent at a time.
- On this Mac: the last window picture an agent got, never a live view.
- On a paired device elsewhere (your phone, for example): a live picture of the screen. Password fields are blacked out.

## When it asks

An agent asks before it pays, sends, publishes, deletes, logs in, installs or signs something; before it acts in
System Settings, a terminal, a code editor or claude-manager itself; and when it cannot tell what a button, Enter or a
shortcut will do. Opening an address in a browser and calculating in Calculator need no answer. A question shows the whole text to be typed, so such a step takes at most 500 characters at a time.
The question shows the part of the window around the button; click or tap the picture to see the whole window.
**Yes, this once** covers that one step. After **No**, the same step is refused for 10 minutes. With no
answer in 10 minutes the step is not done, and you can ask the agent for it again at once.

- On this Mac: click Yes on the card that appears on the screen. The page itself only offers No.
- On a paired device elsewhere: answer Yes or No on the page.

You always type passwords yourself.

## Stop, Esc and your own mouse

- **Stop** on the page, or **Esc** on the Mac, ends it. No agent can use the Mac until you press **Allow again**
  (on this Mac you confirm that on the card). The page says who was stopped, when, and which step was not done.
  If the page loses its connection while an agent holds the Mac, use **Esc**.
- Move the mouse or type, and the agent pauses. After 5 quiet seconds it may go on, after looking at the screen again.
- A locked Mac: the agent waits. It does not wake or unlock it.

## Over Screen Sharing

Your mouse and keyboard over Screen Sharing count as yours: they pause the agent, and your click on the card counts.

## Turning it off

Press **Turn off**. Both macOS permissions are removed and the helper app is deleted. To use it again, turn on both
switches. Use **Stop** if you only want to interrupt for now.

## What it cannot protect against

An agent that runs on your Mac under your account could still fake your yes: by pairing a false device and calling from
another machine, by signing with our local certificate and replacing the dashboard's background job, or by editing the
program files. The rules that block the known commands for this are a belt, not a wall.

## The agent's commands

| Command | What it does |
|---|---|
| `claude-manager desktop see` | Lists the front window and saves its picture |
| `claude-manager desktop click <n> --snap <id>` | Clicks (also `--right`, `--double`) |
| `claude-manager desktop drag <n> --to <n> --snap <id>` | Drags |
| `claude-manager desktop scroll <n> --by 0,300 --snap <id>` | Scrolls |
| `claude-manager desktop type "<text>" --snap <id>` | Types |
| `claude-manager desktop key cmd+s --snap <id>` | Presses keys |
| `claude-manager desktop wait` | Waits while you are asked, have the mouse, or another agent works |
| `claude-manager desktop release` | Frees the Mac for the next agent |

Exit codes: 0 done, 75 try later, 1 refused.

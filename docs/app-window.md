# The dashboard as an app

The dashboard can run in its own window, with its own icon in the Dock or taskbar and the number of things that wait for you on it. It is still the page the CLI serves, so there is one codebase and nothing extra to build, sign or update.

Use this one today: it works on every system, needs no build and updates with the CLI. The [macOS app](native.md) is a native shell around the same page; choose it only if you want its menu-bar item or a Mac without the CLI installed, and use one of the two, or you have two icons.

## Install it

Settings › General › **Install app**, or **More › Install app** in a chat:

| Browser | How |
|---|---|
| Chrome, Edge, Brave | One click, then the browser's own question |
| Safari 17 or later on a Mac | File › Add to Dock…, then Add |
| Firefox and others | They cannot install it; use the command below |

Only the computer that runs claude-manager offers it: not a phone, and not another computer's dashboard opened through a tunnel. It installs from one address only, `http://127.0.0.1:5757` (your saved port). A page opened as `localhost` sends you there first, because a browser treats the two as two apps. Changing the port makes it another app: remove the old one and install again. Install it in one browser, or you get one icon per browser.

## Open it

```bash
claude-manager open --app
```

It starts the dashboard when it is off, waits until the page answers, then opens the first of these it finds:

1. the installed app (an open window comes to the front, no second one);
2. a window without browser bars in Chrome, Edge or Brave. The browser owns this window: its icon is the browser's, and running the command again opens another one;
3. your normal browser, with one line saying why.

The [Video button](break.md) opens this window by itself when you use it in a browser tab, because a tab cannot resize itself to make room.

## In the window

- The title is the chat on screen, with the number of things that need you. The title bar follows the theme.
- In the Workspace, ⌘N (Ctrl+N) starts a new chat. In a browser tab that key stays the browser's.
- The icon's menu has New chat, Needs you and Notes. They go to the open window.
- Links to other sites open in the browser.
- After an update the window loads the new version by itself at a quiet moment, as a tab does.
- When the dashboard stops, the window says so with the command that starts it, and goes on by itself once it is back.
- An app started while the dashboard is off shows the browser's own "This site can't be reached" page. Run the command above. The background service (`claude-manager service install`) starts at login, so this is rare. A service worker could show a nicer page, but it would sit between the window and every page load; we leave it out so nothing can ever be stale.
- Notifications need the window open (it may be behind others). The browser asks once for notifications and once for the microphone; the answers belong to this address in this browser.

## What only native code can do

A menu-bar or tray icon, a shortcut that works in every program, and an icon the CLI installs without a click. On a Mac the [macOS app](native.md) has the menu-bar item already. A shell for Windows too would mean a second toolchain, its own microphone and notification permissions, and signing: $99 a year for Apple, a certificate for Windows ([research](research/native-feel-2026.md)).

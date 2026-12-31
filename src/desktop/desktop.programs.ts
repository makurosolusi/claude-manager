import { tidy } from "./desktop.words.ts";

// The programs agents may never touch, and those in which every action needs a witness or the owner. Pure. Ids and names in lower case; a name backs an id that changed.

/** Also what belongs to it: com.google.chrome.app.…, com.jetbrains.pycharm. */
export const isOf = (id: string, known: Iterable<string>): boolean => [...known].some((k) => id === k || id.startsWith(`${k}.`));

const NEVER_IDS = [
  // macOS's own permission windows and our helper's card.
  "com.makuro.claude-manager.desktop", "com.apple.usernotificationcenter", "com.apple.accessibility.universalaccessauthwarn", "com.apple.securityagent", "com.apple.coreservices.uiagent",
  "com.apple.corelocationagent", "com.apple.localauthentication",
  // Password managers.
  "com.1password", "com.agilebits", "com.bitwarden", "com.apple.passwords", "com.apple.keychainaccess", "org.keepassxc", "com.lastpass", "com.dashlane", "me.proton.pass", "in.sinew",
  "com.nordpass", "com.nordsec.nordpass", "com.markmcguill", "com.hicknhacksoftware.macpass",
];
const NEVER_APPS = new Set([
  "usernotificationcenter", "universalaccessauthwarn", "securityagent", "coreservicesuiagent",
  "1password", "1password 7", "1password 8", "bitwarden", "passwords", "keychain access", "keepassxc", "lastpass", "dashlane", "proton pass", "enpass", "nordpass", "strongbox", "macpass",
]);

/** They can run commands or change the Mac. */
const PROTECTED_IDS = [
  "com.apple.systempreferences", "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "net.kovidgoyal.kitty", "com.mitchellh.ghostty",
  "org.alacritty", "io.alacritty", "com.github.wez.wezterm", "co.zeit.hyper", "org.tabby",
  "com.microsoft.vscode", "com.microsoft.vscodeinsiders", "com.vscodium", "com.todesktop.230313mzl4w4u92", "com.exafunction.windsurf", "dev.zed.zed", "dev.zed.zed-preview", "com.sublimetext", "com.apple.dt.xcode", "com.jetbrains", "com.google.android.studio",
  "com.apple.scripteditor2", "com.apple.automator", "com.apple.shortcuts", "com.raycast", "com.runningwithcrayons",
  "com.apple.installer", "com.apple.diskutility", "com.apple.activitymonitor",
];
const PROTECTED_APPS = new Set([
  "system settings", "system preferences", "terminal", "iterm2", "warp", "kitty", "ghostty", "alacritty", "wezterm", "hyper", "tabby",
  "code", "visual studio code", "visual studio code - insiders", "vscodium", "cursor", "windsurf", "zed", "zed preview", "sublime text", "xcode", "android studio",
  "intellij idea", "intellij idea ce", "pycharm", "pycharm ce", "webstorm", "phpstorm", "goland", "clion", "rider", "rubymine", "rustrover", "datagrip",
  "script editor", "automator", "shortcuts", "raycast", "alfred", "alfred 5", "installer", "disk utility", "activity monitor",
]);

const isIn = (ids: string[], names: Set<string>) => (bundleId: string, name: string): boolean => isOf(bundleId.toLowerCase(), ids) || names.has(tidy(name).toLowerCase());

/** An app agents may not touch at all. */
export const neverApp = isIn(NEVER_IDS, NEVER_APPS);
/** An app in which nothing goes by the rules alone, but for a scroll and marked text, and for looking around in three of them. */
export const protectedApp = isIn(PROTECTED_IDS, PROTECTED_APPS);

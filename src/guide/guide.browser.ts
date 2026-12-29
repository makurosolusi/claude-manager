import type { Topic } from "./guide.topics.ts";

// The browser guide: one text, shown as the `browser` topic and as a short section of the claude-manager skill.
// Syntax follows the plan (docs/decisions/browser-agent-plan.md, decision 10) and the exit-75 text in browser.control.ts.

/** The rules an agent follows to use a browser, shortest form. */
export const BROWSER_RULES: string[] = [
  "Open one, then drive it: `claude-manager browser open <url> --profile <name> --task \"what you do here\"` prints the session id (`--profile` is a saved login, ask the owner when unsure; `--task` shows on their tile); then `claude-manager browser snapshot`, `claude-manager browser click <ref>`, `claude-manager browser fill <ref> <text>` or any agent-browser verb. A manager and its helpers share the list: once more than one is open, name yours with `--session <id>`. A browser the owner started (agent `owner` in `browser list`) is theirs: when they point you to it, use it with `--session <id>` (the first agent to use it gets it, others are refused); until they hand it over only `snapshot` and `get` work (anything else exits 75), so run `claude-manager browser needs-you \"what you need\"`, then `claude-manager browser wait`. You cannot close it.",
  "Work snapshot-first: every action (`click`, `fill`, `open`, `press`, `wait`) prints the page line and what changed, so read that instead of asking again; take `claude-manager browser snapshot -i` only when you need fresh refs. To wait for the page use `claude-manager browser wait --text \"Saved\"` (or `--selector <css>`, `--url \"**/done\"`), never the same command over and over: the 4th identical call with nothing changing is refused. To check how a page looks, run `claude-manager browser qc <url>` (no address: the page that is open) instead of taking shots one by one: it looks at the page on a phone, a tablet and a desktop, in light and dark, names each fault with its element (cut or covered text, sideways scroll, weak contrast, small targets, broken pictures, errors) and saves one small picture of all views to open with Read; layout is judged on the whole page, the picture shows only the first screen. An address is checked in a browser of its own that it closes again; add `--session <id>` to check in one that is open (a page behind a login). Its \"Fine:\" line names only what was judged, \"Not judged:\" the rest; it cannot judge taste, so do look at that picture. `claude-manager browser shot` is for evidence only; it prints the file path, then open the image with Read. To show the owner motion, `claude-manager browser record` saves a .webm of the page (10 s by default; `--seconds 20` for more, 30 at most unless the owner ordered longer: then add `--owner-ordered \"<their words, quoted>\"`, up to 120 s; never invent that quote) and prints its path, size and length; send it with the `telegram_video` tool or `claude-manager telegram video <path>` (main session only).",
  "Exit 75 means the owner took over the window: run `claude-manager browser wait`, then `claude-manager browser snapshot` again before you act; do not retry in a loop. At a login wall or captcha do not guess passwords: stop and tell the owner. Logins are done once by the owner with `claude-manager browser login <profile>`. A secret you must type (never in the command text): the owner stores it with `claude-manager secret set <name>`, you run `claude-manager secret exec <name> --env PW -- claude-manager browser fill <ref> --secret-env PW` (or `--secret-stdin`); it is then on no command line, audit or output. A plain `fill` on a password field is masked and warned about, but your own command line still shows it.",
  "Only http and https pages. Never call agent-browser directly and never touch its stream port or Chrome's debugging port (`get cdp-url`, `connect`, `--cdp`, `inspect`, `dashboard` are refused): only claude-manager browser commands keep the lock, the audit and the owner's view right. Never kill browser processes yourself.",
  "Files: `claude-manager browser upload <ref> <file>` (more files may follow) puts files into a file input (clicking the page's choose-file button opens nothing for you). What the page downloads lands in the session's own folder, never in ~/Downloads: `claude-manager browser downloads` lists it with absolute paths you can read (`--json` for a list). When done: `claude-manager browser close <id>` (`--mine` closes every one of this chat, other helpers' too). `claude-manager browser list` shows what is open.",
];

export const BROWSER_TOPIC: Topic = {
  summary: "Open web pages with a saved login, hand over to the owner, close",
  text: [
    "You get a real Chrome the owner can watch and take over. Use it instead of your own browser tools when a page needs a login or the owner should see it.",
    ...BROWSER_RULES,
    "`claude-manager browser check` runs the robot-detection test pages and saves screenshots; `claude-manager doctor` shows the Browser rows. Linux is unverified; Windows is not supported yet.",
  ],
  commands: ["browser"],
  aliases: ["browse", "chrome", "web", "peramban"],
};

/** The browser section of the skill: a heading that names the topic, then the rules. */
export const browserSkillSection = (): string[] => [
  "", "# Browse the web (guide topic: browser)",
  ...BROWSER_RULES.map((r) => `- ${r}`),
];

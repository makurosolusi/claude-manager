import { BROWSER_IDS } from "./desktop.gate.ts";
import type { Probe } from "./desktop.types.ts";
import { DOCK_ID, FINDER_ID, isDockIcon, isMenuBarIcon } from "./desktop.zones.ts";

// Which programs may send away what is dropped into them or chosen in their Open window. Pure. A program nobody knows counts as one that does.

/** Browsers besides those of BROWSER_IDS, mail, chat and calls. In lower case. */
const SENDERS = [
  "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly", "company.thebrowser.dia", "com.duckduckgo.macos.browser", "app.zen-browser.zen", "com.openai.atlas", "ai.perplexity.comet",
  "com.kagi.kagimacos", "org.torproject.torbrowser",
  "com.apple.mail", "com.microsoft.outlook", "com.readdle.smartemail-mac", "com.readdle.sparkdesktop", "org.mozilla.thunderbird", "com.superhuman.electron", "it.bloop.airmail2",
  "com.mimestream.mimestream", "com.freron.mailmate", "io.canarymail.mac", "ch.protonmail.desktop",
  "com.apple.mobilesms", "com.apple.ichat", "com.apple.facetime", "com.tinyspeck.slackmacgap", "com.hnc.discord", "ru.keepcoder.telegram", "org.telegram.desktop", "com.tdesktop.telegram",
  "net.whatsapp.whatsapp", "org.whispersystems.signal-desktop", "com.microsoft.teams", "com.microsoft.teams2", "us.zoom.xos", "com.skype.skype", "jp.naver.line.mac", "com.tencent.xinwechat",
  "com.tencent.qq", "com.facebook.archon", "com.viber.osx", "im.riot.app", "com.electron.lark", "com.openai.chat", "com.anthropic.claudefordesktop",
];
const SOCIAL = "public.app-category.social-networking";

/** Also what belongs to it, such as a web page kept as a program: com.google.chrome.app.… */
const isOf = (id: string, known: Iterable<string>): boolean => [...known].some((k) => id === k || id.startsWith(`${k}.`));

/** A browser, mail or chat, or a program that does not say what it is. macOS's own say nothing and are known. */
function isSender(bundleId: string, category: string | undefined): boolean {
  const id = bundleId.toLowerCase();
  return isOf(id, BROWSER_IDS) || isOf(id, SENDERS) || category?.toLowerCase() === SOCIAL || (!category && !id.startsWith("com.apple."));
}

/** Whether a file chosen in the Open window of the program at work may leave this Mac. */
export const fileMayLeave = ({ bundleId, category, owner }: Probe): boolean => isSender(bundleId, category) || (!!owner && isSender(owner.bundleId, undefined));

/** Whether what a drag drops may leave this Mac: by the program whose icon it lands on, or by the place it ends in. `category` is that of `end`, never the icon's. An icon in the Dock or menu bar hands it to a program nobody has looked at, and AirDrop to another device. */
export function mayLeave({ end, category, to, opens }: Probe): boolean {
  if (opens?.kind === "program" && isSender(opens.bundleId ?? "", undefined)) return true;
  if (!end) return false;
  const id = end.bundleId.toLowerCase();
  const airDrop = id === FINDER_ID && [end.title, to?.name ?? ""].some((s) => /airdrop/i.test(s));
  return airDrop || id === DOCK_ID || (!!to && (isDockIcon(to) || isMenuBarIcon(to))) || isSender(id, category);
}

// The unread numbers of the owner's chat apps: what GET /api/messages answers and which apps count.
// Shared with the page: no node imports here. Ids and addresses: docs/research/personal-messengers-2026-12.md, section 8.

import type { EarsFrame } from "../voice/voice.ears.types.ts";

export type MessagesState = "ok" | "off" | "permission" | "unsupported" | "failed";

export interface MessagesApp {
  /** The Mac bundle id. */
  id: string;
  name: string;
  /** "" = no badge; null = it could not be read. */
  badge: string | null;
  /** null = the badge is empty or no number. */
  count: number | null;
  /** Set when the app does not run on this dashboard's Mac: the Mac it runs on, since when its number is old (null = fresh), and whether it gave the icon. */
  from?: { name: string; since: number | null; icon?: true };
}

/** One app as it leaves a Mac: the app, its badge and at times its icon, nothing else. */
export interface SharedApp {
  id: string;
  name: string;
  badge: string | null;
  /** A 64 px PNG in base64. */
  icon?: string;
}

/** The longest icon that goes from one Mac to another. */
export const ICON_MAX_CHARS = 16_384;

/** watch: a Messages card is open on the sender's side. badges: the sender's own apps; [] = it has none to tell any more.
 *  ears: one step of playing this Mac's answers on the other; of watch and badges the newest counts, these go one by one in order. */
export interface LinkFrame {
  watch?: boolean;
  badges?: SharedApp[];
  ears?: EarsFrame;
}

/** The last numbers another Mac gave; `at` by this Mac's clock. */
export interface OtherMac {
  name: string;
  at: number;
  apps: SharedApp[];
}

/** One open line to another Mac. */
export interface LinkPeer {
  /** What came over the line, unchecked: the hub checks it. */
  hear(frame: { watch?: unknown; badges?: unknown; ears?: unknown }): void;
  /** The line is gone; the last numbers stay until they are too old. */
  close(): void;
}
/** Opens a line: `who` is the node's name on the laptop, the principal's id on the node. `tell` gets the frames to send, the first at once while a card is open. */
export type OpenLink = (who: string, tell: (frame: LinkFrame) => void) => LinkPeer;

/** "1,234" and "1.234" are thousands; "99+" or "•" are no number. */
const NUMBER = /^(\d+|\d{1,3}([.,]\d{3})+)$/;

export function countOf(badge: string | null): number | null {
  return badge !== null && NUMBER.test(badge) ? Number(badge.replace(/[.,]/g, "")) : null;
}

export interface MessagesAnswer {
  state: MessagesState;
  /** When the last good reading was made (epoch ms). */
  at: number | null;
  /** The page is on the Mac that has the apps. */
  here: boolean;
  /** The name of the Mac this dashboard runs on; "" when it is not known. */
  mac: string;
  apps: MessagesApp[];
}

export interface ChatApp {
  id: string;
  name: string;
  web: string | null;
  /** Only where the maker documents it (and WhatsApp's, which works in practice). */
  phone: string | null;
}

const telegram = (id: string, name: string): ChatApp => ({ id, name, web: "https://web.telegram.org", phone: "tg://" });

export const CHAT_APPS: readonly ChatApp[] = [
  { id: "net.whatsapp.WhatsApp", name: "WhatsApp", web: "https://web.whatsapp.com", phone: "whatsapp://" },
  telegram("ru.keepcoder.Telegram", "Telegram"),
  telegram("com.tdesktop.Telegram", "Telegram Desktop"),
  telegram("org.telegram.desktop", "Telegram Lite"),
  { id: "com.tinyspeck.slackmacgap", name: "Slack", web: "https://app.slack.com", phone: "slack://open" },
  { id: "com.hnc.Discord", name: "Discord", web: "https://discord.com/app", phone: null },
  { id: "com.microsoft.teams2", name: "Teams", web: "https://teams.live.com", phone: null },
  { id: "com.microsoft.Outlook", name: "Outlook", web: "https://outlook.live.com", phone: null },
  { id: "jp.naver.line.mac", name: "LINE", web: null, phone: "https://line.me/R/nv/chat" },
  { id: "org.whispersystems.signal-desktop", name: "Signal", web: null, phone: null },
  { id: "com.tencent.xinWeChat", name: "WeChat", web: "https://web.wechat.com", phone: null },
  { id: "com.vng.zalo", name: "Zalo", web: "https://chat.zalo.me", phone: null },
  { id: "com.kakao.KakaoTalkMac", name: "KakaoTalk", web: null, phone: null },
  { id: "com.facebook.archon", name: "Messenger", web: "https://www.facebook.com/messages", phone: null },
  { id: "com.apple.MobileSMS", name: "Messages", web: null, phone: null },
  { id: "com.apple.mail", name: "Mail", web: "https://www.icloud.com/mail", phone: null },
];

// The unread numbers of the owner's chat apps: what GET /api/messages answers and which apps count.
// Shared with the page: no node imports here. Ids and addresses: docs/research/personal-messengers-2026-12.md, section 8.

export type MessagesState = "ok" | "off" | "permission" | "unsupported" | "failed";

export interface MessagesApp {
  /** The Mac bundle id. */
  id: string;
  name: string;
  /** "" = no badge; null = it could not be read. */
  badge: string | null;
  /** null = the badge is empty or no number. */
  count: number | null;
}

export interface MessagesAnswer {
  state: MessagesState;
  /** When the last good reading was made (epoch ms). */
  at: number | null;
  /** The page is on the Mac that has the apps. */
  here: boolean;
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

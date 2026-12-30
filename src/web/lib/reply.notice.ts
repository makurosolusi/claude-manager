// The rules of the floating notice of a manager's spoken reply (components/reply.notice.tsx): pure.

export interface ReplyNoticeSeen {
  /** The chat that is open on the page; null when none is. */
  openChat: string | null;
  /** Whose reply it is; missing from an older host. */
  managerId?: string;
  /** This page reads it aloud: its voice switch is on, no other page reads it and the browser does not block sound. */
  playsHere: boolean;
  subtitlesOn: boolean;
  /** The companion's bubble shows the sentence being read. */
  bubbleUp: boolean;
}

/** False when the owner already sees the reply: its chat is open, or it is read here with its sentence on screen. */
export function showsReplyNotice({ openChat, managerId, playsHere, subtitlesOn, bubbleUp }: ReplyNoticeSeen): boolean {
  if (openChat !== null && openChat === managerId) return false;
  return !(playsHere && subtitlesOn && (openChat !== null || bubbleUp));
}

/** The sentence without its Markdown signs; a link keeps its words. Single underscores stay: they are part of names. */
export const plainReply = (text: string): string =>
  text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*+|__|~~|`+|^\s*(#{1,6}|>)\s+/gm, "").trim();

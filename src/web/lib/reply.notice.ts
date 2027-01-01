/** A spoken reply's sentence for the floating notice (components/reply.notice.tsx) without its Markdown signs; a link keeps its words.
 *  Single underscores stay: they are part of names. */
export const plainReply = (text: string): string =>
  text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*+|__|~~|`+|^\s*(#{1,6}|>)\s+/gm, "").trim();

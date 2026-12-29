// What of a manager's line is its own words. Claude Code turns longer words written between tool calls into a `thinking` block
// ("narration"); only the line around it tells them from real thinking, which nobody may see. This is the one place that rule stands.

type Json = Record<string, any>; // Claude Code's own lines: untyped, and they change between versions

/** Claude Code's mark on the saved row of a narration block, as the raw line has it (inside JSON strings quotes are escaped). */
export const NARRATION_ROW = '"staysIfReplyIsCut":true';

/** Whether block `i` of the line is narration: the live line lists them; a saved row is marked, and holds one block. */
function isNarration(line: Json, content: Json[], i: number): boolean {
  if (Array.isArray(line.narration_block_indexes) && line.narration_block_indexes.includes(i)) return true;
  // With two thinking blocks the row's mark would not say which one it means: neither is shown.
  return line.staysIfReplyIsCut === true && content.filter((b) => b?.type === "thinking").length === 1;
}

/**
 * The content blocks of an assistant line, live or saved: narration as the `text` block it was written as, real thinking (and
 * narration whose words were left out, as in older transcripts) gone.
 */
export function saidBlocks(line: Json): Json[] {
  const content: Json[] = Array.isArray(line.message?.content) ? line.message.content : [];
  return content.flatMap((b, i) => {
    if (b?.type !== "thinking") return [b];
    return typeof b.thinking === "string" && b.thinking.trim() && isNarration(line, content, i) ? [{ type: "text", text: b.thinking }] : [];
  });
}

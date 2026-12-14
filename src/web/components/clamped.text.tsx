/** Text cut to 2 or 3 lines with a show-more toggle; pass-through stub until G1 adds the clamp, markdown and links. */
export function ClampedText(p: { text: string; lines?: 2 | 3; markdown?: boolean; links?: boolean }) {
  return <span>{p.text}</span>;
}

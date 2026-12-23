// The made-up words of the measuring chat (perf.claude.ts writes them, workspace.perf.ts waits for them).

/** Questions and answers of the long chat: 250 of each are 500 messages. */
export const TURNS = 250;
export const WORDS = 2_000;
export const PIECE_CHARS = 20;
export const PIECE_GAP_MS = 10;
/** Between his message and the first piece, so the start of the turn is not measured with the pieces. */
export const STREAM_WAIT_MS = 1_500;
export const STREAM_START = "Stream begins";
export const STREAM_END = "Stream ends here.";

const SENTENCE = "This part explains why each choice was made, so you can judge whether the order fits the way you work every day.";

/** One answer of the long chat: a heading, a list, a table and a code block. */
export const answerText = (i: number): string => [
  `Answer ${i}: \`part.${i}\` keeps the list in order.`, "## What it does", `- **Reads** the rows of src/part.${i}.ts\n- **Sorts** them by name\n- Leaves the *newest* on top`,
  "| Size | Before | After |\n|---|---|---|\n| Laptop | 48 rows | 6 rows |\n| Phone | cut off | fits |",
  `\`\`\`ts\nexport const pick${i} = (rows: Row[], q: string) =>\n  rows.filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));\n\`\`\``, SENTENCE,
].join("\n\n");

/** The streamed answer: WORDS words, with a list, a table and code on the way. */
export function longAnswer(): string {
  const out = [STREAM_START];
  const words = () => out.join(" ").split(/\s+/).length;
  for (let i = 1; words() < WORDS - 4; i++) out.push(i % 5 === 0 ? answerText(1_000 + i) : `${SENTENCE} ${SENTENCE}`);
  return `${out.join("\n\n")}\n\n${STREAM_END}`;
}

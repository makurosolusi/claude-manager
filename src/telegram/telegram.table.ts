// Markdown tables for a phone: Telegram has no table tag and raw pipe rows wrap into a mess on a narrow screen.

/** A table whose aligned lines fit in this many characters is sent as a monospace block; a wider one as cards. */
export const TABLE_MAX_WIDTH = 40;
/** Body rows shown from one table; the rest is named in a "(continued: ...)" line. */
export const TABLE_MAX_ROWS = 15;
const PRE_GAP = " │ ";

/** What to send for a table: aligned lines for a `<pre>` block, or one markdown card per row, plus an optional closing line. */
export interface TableLayout { kind: "pre" | "cards"; lines: string[]; continued: string | null }

/** Cells of one table row; `\|` stays inside its cell. */
export function splitRow(row: string): string[] {
  const cells = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/);
  return cells.map((c) => c.replace(/\\\|/g, "|").trim());
}

const pad = (s: string, w: number): string => s + " ".repeat(Math.max(0, w - [...s].length));

/** Lays out a Markdown table (header row, separator row, body rows) for a narrow chat. */
export function layoutTable(rows: string[]): TableLayout {
  const [head = [], , ...body] = rows.map(splitRow);
  const shown = body.slice(0, TABLE_MAX_ROWS);
  const more = body.length - shown.length;
  const continued = more > 0 ? `(continued: ${more} more rows in the dashboard)` : null;
  const cols = Math.max(head.length, ...shown.map((r) => r.length));
  const widths = Array.from({ length: cols }, (_, c) => Math.max(...[head, ...shown].map((r) => [...(r[c] ?? "")].length)));
  const width = widths.reduce((a, b) => a + b, 0) + PRE_GAP.length * (cols - 1);
  if (width <= TABLE_MAX_WIDTH) {
    const line = (r: string[]): string => widths.map((w, c) => pad(r[c] ?? "", w)).join(PRE_GAP).trimEnd();
    const rule = widths.map((w) => "─".repeat(w)).join("─┼─");
    return { kind: "pre", lines: [line(head), rule, ...shown.map(line)], continued };
  }
  const cards = shown.map((r) => {
    const lines = [`**${r[0] ?? ""}**`];
    for (let c = 1; c < cols; c++) lines.push(`${head[c] ?? ""}: ${r[c] ?? ""}`);
    return lines.join("\n");
  });
  return { kind: "cards", lines: cards, continued };
}

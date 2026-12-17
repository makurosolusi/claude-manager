// The "Next:" line every browser error ends with: what the agent should do now, chosen from what the error says.

const SNAPSHOT = "claude-manager browser snapshot -i";
const ASK = 'claude-manager browser needs-you "<why>"';

/** Pattern of an error's text and the step that follows it; the first match wins. */
const HINTS: [RegExp, string][] = [
  [/no browser session|was closed|is closed|no open browser|belongs to another/i, "claude-manager browser list, then open your own with claude-manager browser open <url>"],
  [/timeout|timed out|did not (appear|become|match|go idle)/i, `${SNAPSHOT} to see what is on the page, or ${ASK}`],
  [/strict mode|multiple elements|matched \d+ elements/i, `${SNAPSHOT} and use one @e ref instead of a selector that matches many`],
  [/not visible|hidden|intercept|obscured|covered/i, `${SNAPSHOT}; close or scroll past what covers it, then retry`],
  [/not found|resolved to 0|no element|stale|unknown ref|ref .* not/i, `${SNAPSHOT} for fresh refs`],
  [/only http|not a url|scheme/i, "give a full http(s) address, as in claude-manager browser open <url>"],
  [/secret/i, "run it under `claude-manager secret exec <name> --env NAME -- ...` (see claude-manager guide browser)"],
  [/usage:/i, "fix the command as the usage above shows"],
];
const FALLBACK = `${SNAPSHOT} to see the page, or ${ASK} to ask the owner`;

/** The step to take after an error with this text. */
export const nextHint = (text: string): string => HINTS.find(([re]) => re.test(text))?.[1] ?? FALLBACK;

/** The text with a final `Next:` line, chosen from the text and `also` (output that explains it); unchanged when it has one already. */
export const withNext = (text: string, also = ""): string => (/^Next:/m.test(text) ? text : `${text.trimEnd()}\nNext: ${nextHint(`${text}\n${also}`)}`);

/** The refusal of a call that repeated `n` times with the page unchanged. */
export const loopMessage = (verb: string, n: number): string =>
  `refused: \`${verb}\` ran ${n} times and the page did not change; repeating it tells you nothing.\nNext: ${SNAPSHOT}, claude-manager browser wait --text "<expected>", or ${ASK}.`;

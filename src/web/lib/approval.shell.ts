// A small, strict reader of shell commands for the approval card's sentence (approval.sentence.ts). It splits a script into
// steps and words the way a shell would, and gives up (null) on anything it cannot follow: the card then shows the command
// as it is. It never runs, expands or resolves anything.

/** One word after quotes and escapes. `dynamic`: holds a variable, so its value is not known. `glob`: may stand for several names. */
export interface Word { text: string; dynamic: boolean; glob: boolean }
/** One command. `piped`: it reads the step before it. `writes`: the files its output goes to. */
export interface Step { words: Word[]; piped: boolean; writes: Word[] }

/** Longer scripts are shown, not read. */
const SOURCE_MAX = 20_000;
/** Words that open a block, a loop or a function: what runs, and how often, is no longer a plain list of steps. */
const KEYWORDS = new Set(["if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function", "coproc", "{", "}", "!", "[["]);

/** The steps of `src` in order, or null when it holds something this reader cannot follow. */
export function parseShell(src: string): Step[] | null {
  if (src.length > SOURCE_MAX) return null;
  const steps: Step[] = [];
  let step: Step = { words: [], piped: false, writes: [] };
  let word: Word | null = null;
  let redirect: "read" | "write" | null = null;
  const open = (): Word => (word ??= { text: "", dynamic: false, glob: false });
  const endWord = () => {
    if (!word) return;
    if (redirect === "write") step.writes.push(word);
    else if (redirect === null) step.words.push(word);
    redirect = null;
    word = null;
  };
  const endStep = (piped: boolean): boolean => {
    endWord();
    if (redirect) return false; // "> " with no file
    if (step.words.length || step.writes.length) steps.push(step);
    step = { words: [], piped, writes: [] };
    return true;
  };

  let i = 0;
  /** `$` at `i`: a plain variable marks the word; a command, arithmetic or `$'…'` is not followed. */
  const variable = (): boolean => {
    const next = src[i + 1] ?? "";
    if (next === "(" || next === "'" || next === '"') return false;
    if (next === "{") {
      const end = src.indexOf("}", i);
      if (end < 0 || /[`(]/.test(src.slice(i, end))) return false;
      open().dynamic = true;
      open().text += src.slice(i, end + 1);
      i = end + 1;
      return true;
    }
    if (/[\w@*#?$!-]/.test(next)) open().dynamic = true;
    open().text += "$";
    i++;
    return true;
  };

  while (i < src.length) {
    const c = src[i]!;
    if (c === "\\") {
      if (src[i + 1] === undefined) return null;
      if (src[i + 1] !== "\n") open().text += src[i + 1];
      i += 2;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return null;
      open().text += src.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      open();
      i++;
      while (src[i] !== '"') {
        const q = src[i];
        if (q === undefined || q === "`") return null;
        if (q === "\\") {
          const next = src[i + 1] ?? "";
          if (next !== "\n") open().text += /["\\$`]/.test(next) ? next : `\\${next}`;
          i += 2;
        } else if (q === "$" && src[i + 1] !== '"') {
          if (!variable()) return null;
        } else { open().text += q; i++; }
      }
      i++;
    } else if (c === "$") {
      if (!variable()) return null;
    } else if (c === "`" || c === "(" || c === ")") {
      return null;
    } else if (c === "#" && !word) {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end;
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else if (c === "&" && src[i + 1] === ">") {
      endWord();
      redirect = "write";
      i += src[i + 2] === ">" ? 3 : 2;
    } else if (c === "\n" || c === ";" || c === "\r" || c === "&" || c === "|") {
      const two = src.slice(i, i + 2);
      const piped = c === "|" && two !== "||";
      if (!endStep(piped)) return null;
      i += two === "&&" || two === "||" || two === "|&" ? 2 : 1;
    } else if (c === ">" || c === "<") {
      if (src[i + 1] === "(" || src.startsWith("<<", i) || src.startsWith("<>", i)) return null;
      if (word && /^\d$/.test((word as Word).text)) word = null; // the "2" of "2>"
      endWord();
      if (redirect) return null;
      i++;
      if (c === ">" && (src[i] === ">" || src[i] === "|")) i++;
      const copy = /^&(?:\d|-)/.exec(src.slice(i, i + 2)); // "2>&1": no file
      if (copy) i += 2;
      else {
        if (src[i] === "&") i++;
        redirect = c === ">" ? "write" : "read";
      }
    } else {
      const w = open();
      if (/[*?[{]/.test(c)) w.glob = true;
      w.text += c;
      i++;
    }
  }
  if (!endStep(false)) return null;
  return steps.some((s) => s.words[0] && KEYWORDS.has(s.words[0].text)) ? null : steps;
}

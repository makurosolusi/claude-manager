// The question test of memory search: a JSONL set of questions with known answers, and the engines that are asked them.

export const SOURCES = ["note", "task", "chat", "document"] as const;
export type Source = (typeof SOURCES)[number];
export const LANGS = ["id", "en"] as const;

/** One item of memory: note id, task id, `<session>/<message>`, or a document's path inside the project. */
export interface EvalHit { source: Source; ref: string }

/** `want` = the answers, any one counts. `wordings` = other ways to ask, written without having seen the answer. */
export interface Question { id: string; q: string; lang: (typeof LANGS)[number]; wordings: string[]; want: EvalHit[] }

/** A way of searching; `search` returns its hits best first. */
export interface Engine { name: string; search(question: Question): Promise<EvalHit[]> }

const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isHit = (v: unknown): boolean => !!v && SOURCES.includes((v as EvalHit).source) && text((v as EvalHit).ref);

/** What is wrong with a line's value, naming fields only; null when it is a question. */
function wrong(v: unknown): string | null {
  if (!v || typeof v !== "object") return "not an object";
  const x = v as Partial<Question>;
  if (!text(x.id)) return "id must be a non-empty string";
  if (!text(x.q)) return "q must be a non-empty string";
  if (!LANGS.includes(x.lang!)) return `lang must be one of ${LANGS.join(", ")}`;
  if (!Array.isArray(x.wordings) || !x.wordings.every(text)) return "wordings must be a list of strings";
  if (!Array.isArray(x.want) || !x.want.length || !x.want.every(isHit)) return `want must be a non-empty list of {source: ${SOURCES.join("|")}, ref}`;
  return null;
}

/** The questions of a JSONL text; a bad line throws with its number and never its content (sets can be private). */
export function parseQuestions(jsonl: string, file: string): Question[] {
  const out: Question[] = [];
  const ids = new Set<string>();
  jsonl.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const bad = (why: string, cause?: unknown) => new Error(`${file} line ${i + 1}: ${why}`, { cause });
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch (err) {
      throw bad("not valid JSON", err);
    }
    const why = wrong(v);
    if (why) throw bad(why);
    const question = v as Question;
    if (ids.has(question.id)) throw bad(`id ${question.id} is used twice`);
    ids.add(question.id);
    out.push(question);
  });
  if (!out.length) throw new Error(`${file}: no questions`);
  return out;
}

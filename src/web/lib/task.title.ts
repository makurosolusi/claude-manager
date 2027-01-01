// Task titles as the owner reads them: the board labels rows "T-12 Add login" and a manager calls a step "T-12: Add login", the card and board show just "Add login".

/** One number, or several of them: "T-12", "T-12, T-13". */
const LEADING = /^\s*(T-\d{1,7}(?:\s*(?:[,+&/]|and|dan)\s*T-\d{1,7})*)(?::\s*|\s+|$)/;

/** A title without its leading "T-n " or "T-n: "; a title that is only an id stays as it is. */
export const stripTaskId = (title: string): string => {
  const rest = title.replace(LEADING, "");
  return rest.trim() ? rest : title;
};

/** The task numbers a title begins with, each once. */
export const leadingTasks = (title: string): number[] => [...new Set((LEADING.exec(title)?.[1]?.match(/\d+/g) ?? []).map(Number))];

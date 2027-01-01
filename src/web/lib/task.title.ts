// Task titles as the owner reads them: the board labels rows "T-12 Add login" and a manager calls a step "T-12: Add login", the card and board show just "Add login".

const TASK_ID_PREFIX = /^\s*T-\d+(?::\s*|\s+)/;

/** A title without its leading "T-n " or "T-n: "; a title that is only an id stays as it is. */
export const stripTaskId = (title: string): string => {
  const rest = title.replace(TASK_ID_PREFIX, "");
  return rest.trim() ? rest : title;
};

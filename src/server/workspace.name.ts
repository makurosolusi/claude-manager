// The name rules of New project…, shared by the server and the page (no Node imports, so the web bundle can use it).

/** Longest name a new project folder may have. */
export const MAX_PROJECT_NAME = 100;

/** Why `name` cannot be a new folder name, or null. */
export function nameProblem(name: string): string | null {
  if (name.trim() === "") return "Enter a name";
  if (name.length > MAX_PROJECT_NAME) return `Use at most ${MAX_PROJECT_NAME} characters`;
  if (/[/\\]/.test(name)) return "A name cannot contain / or \\";
  if (name.includes("..")) return "A name cannot contain ..";
  if (name.startsWith(".")) return "A name cannot start with a dot";
  if (/[\u0000-\u001f\u007f]/.test(name)) return "A name cannot contain control characters";
  if (name !== name.trim()) return "A name cannot start or end with a space";
  return null;
}

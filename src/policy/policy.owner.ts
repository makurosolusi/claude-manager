// Browser-safe (no imports): the web Rules panel shows this, and policy.identity.ts pulls in CLI code the bundle can't.

type OwnerCell = (cap: "push" | "delete") => string;

/** The actions a manager's row leaves to the owner: push and delete unless it allows them. */
export const ownerHeld = (cell: OwnerCell): string[] =>
  [...(cell("push") === "allow" ? [] : ["push"]), ...(cell("delete") === "allow" ? [] : ["recursive delete"])];

/** What the owner keeps, for the manager's identity text: `ownerHeld`, and release timing always. */
export function ownerNote(cell: OwnerCell): string {
  const held = ownerHeld(cell);
  return `${held.length ? `Owner-only actions: ${held.join(", ")}. ` : ""}Publish, deploy and release need the owner's decision on timing.`;
}

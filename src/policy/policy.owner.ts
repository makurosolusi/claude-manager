// Browser-safe (no imports): the web Rules panel shows this, and policy.identity.ts pulls in CLI code the bundle can't.

/** The default owner-only list, as the Rules panel shows it; a manager's identity text derives its own from its row (`ownerNote`). */
export const OWNER_ONLY = "push, publish, deploy, release, recursive delete";

/** What the owner keeps, for the manager's identity text: push and delete unless its row allows them; release timing always. */
export function ownerNote(cell: (cap: "push" | "delete") => string): string {
  const held = [...(cell("push") === "allow" ? [] : ["push"]), ...(cell("delete") === "allow" ? [] : ["recursive delete"])];
  return `${held.length ? `Owner-only actions: ${held.join(", ")}. ` : ""}Publish, deploy and release need the owner's decision on timing.`;
}

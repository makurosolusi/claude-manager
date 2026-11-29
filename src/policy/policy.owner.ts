// Browser-safe (no imports): the web Rules panel shows this, and policy.identity.ts pulls in CLI code the bundle can't.

/** Actions only the owner may take, never a manager or worker; the text agents read in their identity block and the Rules panel shows. */
export const OWNER_ONLY = "push, publish, deploy, release, recursive delete";

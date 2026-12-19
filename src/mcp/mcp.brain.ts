import { addNote, clampLimit, editNote, listNotes, NOTES_LIMIT, NOTES_LIMIT_MAX, rankNotes, removeNote, searchPage, type Actor } from "../brain/brain.memory.ts";
import { PROFILE_EVIDENCE_MAX, type MemoryItem, type MemoryScope } from "../brain/brain.memory.types.ts";
import { splitRefArgs } from "../brain/brain.refs.ts";
import { toSectionId } from "../brain/brain.update.ts";
import { projectKeyOf } from "../host/pins.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "./mcp.server.ts";

// brain_* tools: a host manager reads and writes notes in-process (files, no host round trip). Every write records
// source.by = "manager:<managerId>". Workers have no MCP server, so they can't reach these.

export interface BrainToolDeps {
  managerId: string;
  project?: string;
}

const SCOPE = { enum: ["global", "project"], description: "global = every project; project = this one. Omit for both." };
const ID = { type: "string", description: "note id: g<n> global, b<n> project" };
const LIMIT = { type: "integer", minimum: 1, maximum: NOTES_LIMIT_MAX, description: `how many notes to return (default ${NOTES_LIMIT})` };
/** Only what a manager needs to read a note; "+N more" when the limit left some out. */
const slim = ({ notes, more }: { notes: MemoryItem[]; more: number }) => ({
  notes: notes.map((n) => ({ id: n.id, scope: n.scope, ...(n.section ? { section: n.section } : {}), text: n.text, ...(n.archived ? { archived: true } : {}) })),
  ...(more ? { more: `+${more} more` } : {}),
});
const scopeArg =(v: unknown): MemoryScope | undefined => (v === "global" || v === "project" ? v : undefined);
const idScope = (id: unknown): MemoryScope | null => (typeof id === "string" && /^[gb]\d+$/.test(id) ? (id.startsWith("g") ? "global" : "project") : null);

/** Runs a store call; its error (bad text, unknown id, pinned rules) becomes the tool's error text. */
async function guarded(what: string, fn: () => Promise<unknown> | unknown): Promise<ToolResult> {
  try {
    return toolOk(JSON.stringify(await fn()));
  } catch (err) {
    return toolError(`${what} failed: ${err instanceof Error ? err.message : String(err)}. Nothing was changed.`);
  }
}

export function brainTools(d: BrainToolDeps): McpTool[] {
  const key = () => projectKeyOf(d.project ?? process.cwd());
  const actor: Actor = `manager:${d.managerId}`;
  const byId = (name: string, run: (id: string, scope: MemoryScope, args: Record<string, unknown>) => Promise<unknown>, extra: Record<string, unknown> = {}): McpTool => ({
    name,
    description: name === "brain_edit" ? "Change the text of a brain note. A global note is never changed directly: your edit becomes a pending proposal the owner approves." : "Remove a brain note you wrote. Global notes, pinned notes, decisions and notes written by the owner or another manager are owner-only.",
    inputSchema: { type: "object", properties: { id: ID, ...extra }, required: ["id", ...Object.keys(extra)] },
    handler: (args) => {
      const scope = idScope(args.id);
      return scope ? guarded(name, () => run(String(args.id), scope, args)) : Promise.resolve(toolError("id must look like g3 or b12."));
    },
  });
  return [
    {
      name: "brain_list",
      description: `List brain notes, best first: rules for every project (global) and this project's notes as {id, scope, section, text}, plus how many more there are. Default ${NOTES_LIMIT}, max ${NOTES_LIMIT_MAX}.`,
      inputSchema: { type: "object", properties: { scope: SCOPE, limit: LIMIT } },
      handler: (args) => guarded("brain_list", () => slim(rankNotes(listNotes({ scope: scopeArg(args.scope), key: key() }), args.limit))),
    },
    {
      name: "brain_search",
      description: `Search brain notes, the archive included, for notes holding every word; best first as {id, scope, section, text, archived?}, plus how many more matched. Default ${NOTES_LIMIT}, max ${NOTES_LIMIT_MAX}. Use it before deciding something the brain may already cover.`,
      inputSchema: { type: "object", properties: { query: { type: "string" }, scope: SCOPE, limit: LIMIT }, required: ["query"] },
      handler: (args) => guarded("brain_search", async () => slim(await searchPage(String(args.query ?? ""), { scope: scopeArg(args.scope), key: key(), limit: clampLimit(args.limit) }))),
    },
    {
      name: "brain_add",
      description: "Add a note. scope global = a fact or preference of the owner for every project: it is only a proposal ({status: pending, id}) and never active until the owner approves it, so pass the owner's own words as evidence; no personal data; project = this project. A near-duplicate is merged, not added twice.",
      inputSchema: { type: "object", properties: { text: { type: "string" }, scope: { enum: ["global", "project"] }, section: { type: "string" }, evidence: { type: "string", maxLength: PROFILE_EVIDENCE_MAX, description: "Global proposals: the owner's own words that back the note." }, refs: { type: "array", items: { type: "string" }, maxItems: 3, description: "Up to 3: files or commit:<sha> the note rests on (it is flagged stale when they change), or role:<x> / model:<x> naming who wrote it. Paths in the text are picked up too." } }, required: ["text", "scope"] },
      handler: (args) => {
        const scope = scopeArg(args.scope);
        if (!scope) return Promise.resolve(toolError('scope must be "global" or "project".'));
        const section = args.section === undefined ? undefined : toSectionId(args.section);
        if (section === null) return Promise.resolve(toolError(`unknown section ${JSON.stringify(args.section)}.`));
        return guarded("brain_add", () => {
          const { by, refs } = splitRefArgs(Array.isArray(args.refs) ? args.refs.map(String) : []);
          const evidence = typeof args.evidence === "string" ? args.evidence : undefined;
          return addNote({ scope, text: String(args.text ?? ""), actor, key: key(), cwd: d.project ?? process.cwd(), refs, ...(evidence ? { evidence } : {}), ...(by ? { by } : {}), ...(section ? { section } : {}) })
            .then((r) => (r.pending ? { status: "pending", id: r.item.id, saved: r.saved } : r));
        });
      },
    },
    byId("brain_edit", (id, scope, args) => editNote(scope, id, String(args.text ?? ""), actor, key()), { text: { type: "string" } }),
    byId("brain_remove", (id, scope) => removeNote(scope, id, actor, key())),
  ];
}

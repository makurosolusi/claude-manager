import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import { fitNote } from "./brain.fit.ts";
import { contradictions } from "./brain.contradict.ts";
import { checkText } from "./brain.text.ts";
import type { OwnerWordsLookup } from "./brain.provenance.ts";
import {
  PROFILE_CANDIDATE_TTL_MS, PROFILE_EVIDENCE_MAX, PROFILE_EXPIRED_MAX, PROFILE_PENDING_MAX, type GlobalBrain, type MemoryItem, type MemorySource, type ProfileApproval,
} from "./brain.memory.types.ts";

// The owner profile: global notes are active once the owner approved them, by a click or by his own words (a proposal
// whose evidence is found in what he wrote, see brain.provenance.ts). Anything else is a pending candidate: never injected,
// never blocking, and it expires quietly after PROFILE_CANDIDATE_TTL_MS. Old notes without `approval` stay active as legacy.

export type ApprovalVia = ProfileApproval["via"];

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const LONG_NUMBER = /\+?\d(?:[\s().-]?\d){8,}/; // a phone number or a card-like number
const STREET = /\b\d{1,5}\s+(?:[\p{L}.]+\s+){0,3}(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|jalan|jl)\b|\b(?:jalan|jl\.?)\s+\p{L}+/iu;
const PERSONAL: readonly [RegExp, string][] = [[EMAIL, "an email address"], [LONG_NUMBER, "a phone or card-like number"], [STREET, "a street address"]];

/** Why `text` may not go in the profile (a secret, an email, a phone or card-like number, a street address), or null. The owner's first name is fine. */
export function profileRefusal(text: string): string | null {
  const c = checkText(text);
  if ("reason" in c) return c.reason;
  if (maskText(c.text, { prose: true }).masked) return "text looks like a secret";
  const hit = PERSONAL.find(([re]) => re.test(c.text));
  return hit ? `text holds ${hit[1]}; the profile keeps no personal data` : null;
}

/** The approval of a note; a note without one is the owner's own, or legacy (written before approval existed). */
export const approvalOf = (i: MemoryItem): ProfileApproval => i.approval ?? { by: i.source.by === "owner" ? "owner" : "legacy", at: i.createdAt, via: "migration" };

/**
 * A note that is the owner's rule: he approved it and he pinned it, himself. Not one whose pin or approval came another way: words
 * found in his messages ("owner-words") approve a note without him, and may carry the pin of the note it replaced; an import
 * ("migration") carries pins from another machine. His pin on such a note is his approval (`pinNote`), and then it is one.
 */
export const isOwnerRule = (i: MemoryItem): boolean =>
  i.scope === "global" && i.pinned && approvalOf(i).by === "owner" && i.approval?.via !== "migration" && i.approval?.via !== "owner-words";

export const ownerApproval = (via: ApprovalVia, now: string): ProfileApproval => ({ by: "owner", at: now, via });

/** Stamps the owner's approval on the notes `ids` of the active list. */
export function approve(b: GlobalBrain, ids: readonly string[], via: ApprovalVia, now: string): void {
  for (const i of b.items) if (ids.includes(i.id)) i.approval = ownerApproval(via, now);
}

/** Ids of the notes and other candidates that `c` may contradict (a flag for the owner, never a block). The note `c` replaces is left out: it goes when `c` is approved. */
export function conflictsOf(b: GlobalBrain, c: MemoryItem): string[] {
  const others = [...b.items, ...b.candidates].filter((i) => i.id !== c.id && i.id !== c.replaces);
  return contradictions([c, ...others]).flatMap(([x, y]) => (x === c.id ? [y] : y === c.id ? [x] : []));
}

/** The pending candidates with their `conflicts`; a summarizer's suggestion has none stored, so they are worked out now. */
export const candidatesView = (b: GlobalBrain): MemoryItem[] => b.candidates.map((c) => {
  const conflicts = c.conflicts ?? conflictsOf(b, c);
  return conflicts.length ? { ...c, conflicts } : c;
});

export interface ProposeOpts {
  evidence?: string;
  /** The active note this proposal would replace. */
  replaces?: string;
}

/** The evidence as stored (trimmed, cut to PROFILE_EVIDENCE_MAX); throws when the text or the evidence holds a secret or personal data. */
export function checkProposal(text: string, evidence?: string): string | undefined {
  const ev = evidence?.trim().slice(0, PROFILE_EVIDENCE_MAX) || undefined;
  const bad = profileRefusal(text) ?? (ev ? profileRefusal(ev) : null);
  if (bad) throw new CliError(`global note refused: ${bad}`);
  return ev;
}

/** The approval of a note found in the owner's own words at `ref` ("inbox#30", "CLAUDE.md"): no click needed. */
export const ownerWordsApproval = (ref: string, now: string): ProfileApproval => ({ by: "owner", at: now, via: "owner-words", source: ref });

/** Moves `gone` from the candidates to `expired` (newest last, at most PROFILE_EXPIRED_MAX kept). */
function retire(b: GlobalBrain, gone: readonly MemoryItem[], now: string): void {
  if (!gone.length) return;
  const ids = new Set(gone.map((c) => c.id));
  b.candidates = b.candidates.filter((c) => !ids.has(c.id));
  b.expired = [...(b.expired ?? []), ...gone.map((c) => ({ ...c, expiredAt: now }))].slice(-PROFILE_EXPIRED_MAX);
}

/** Candidates older than PROFILE_CANDIDATE_TTL_MS expire quietly; returns how many. */
export function expireCandidates(b: GlobalBrain, now: Date): number {
  const old = b.candidates.filter((c) => now.getTime() - Date.parse(c.createdAt) > PROFILE_CANDIDATE_TTL_MS);
  retire(b, old, now.toISOString());
  return old.length;
}

/** A legacy note whose text or evidence is the owner's own words becomes owner-approved via "owner-words"; returns how many. */
export function upgradeLegacy(b: GlobalBrain, lookup: () => OwnerWordsLookup, now: string): number {
  const legacy = b.items.filter((i) => approvalOf(i).by === "legacy");
  if (!legacy.length) return 0;
  const find = lookup();
  let n = 0;
  for (const i of legacy) {
    const ref = find(i.text) ?? (i.evidence ? find(i.evidence) : null);
    if (!ref) continue;
    i.approval = ownerWordsApproval(ref, now);
    n++;
  }
  return n;
}

/**
 * Files `text` as a pending candidate (never active). A repeat of a note or candidate is returned as is. Refuses
 * personal data and secrets; a full queue (PROFILE_PENDING_MAX) drops its oldest candidates to `expired`.
 */
export function propose(b: GlobalBrain, text: string, source: MemorySource, now: string, o: ProposeOpts = {}): { item: MemoryItem; merged: boolean } {
  const evidence = checkProposal(text, o.evidence);
  const c = fitNote(text, [...b.items.filter((i) => i.id !== o.replaces), ...b.candidates]); // a reworded edit is not a duplicate of the note it replaces
  if ("reason" in c) throw new CliError(`note ${c.reason}`);
  const fresh = c.pieces.filter((p) => !p.dup);
  if (!fresh.length) return { item: c.pieces[0]!.dup!, merged: true };
  retire(b, b.candidates.slice(0, Math.max(0, b.candidates.length + fresh.length - PROFILE_PENDING_MAX)), now);
  const made = fresh.map((p): MemoryItem => ({
    id: `g${++b.seq}`, text: p.text, scope: "global", pinned: false, createdAt: now, source, uses: 0,
    ...(evidence ? { evidence } : {}), ...(o.replaces ? { replaces: o.replaces } : {}),
  }));
  for (const m of made) {
    const hits = conflictsOf(b, m);
    if (hits.length) m.conflicts = hits;
  }
  b.candidates.push(...made);
  return { item: made[0]!, merged: false };
}

/** Owner confirms a legacy note: it keeps its text and gains the owner's approval. */
export function confirm(b: GlobalBrain, id: string, via: ApprovalVia, now: string): MemoryItem {
  const n = b.items.find((i) => i.id === id);
  if (!n) throw new CliError(`no global note ${id}`, 1, "not_found");
  n.approval = ownerApproval(via, now);
  return n;
}

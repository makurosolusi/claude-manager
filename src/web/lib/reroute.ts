import { fmtInt, fmtModel } from "./format.ts";
import { words } from "../../lang/lang.ts";

/** Why a request can be served by another model, and what to do about it (shared tail of every rerouted tooltip). */
export const REROUTE_HINT = "A proxy or gateway (ANTHROPIC_BASE_URL) may be remapping models. Run `claude-manager doctor`.";
/** Header tooltip of the Rerouted column. */
export const REROUTE_COLUMN_NOTE = "Share of requests answered by another model than asked for";

const SAY = words(
  {
    hint: REROUTE_HINT, columnNote: REROUTE_COLUMN_NOTE,
    served: (requested: string, served: string) => `Requested ${requested}, served by ${served}.`,
    of: (count: number, total: number) => `${fmtInt(count)} of ${fmtInt(total)} rerouted`,
    mark: (count: number, total: number) => `${fmtInt(count)} of ${fmtInt(total)} requests rerouted.`,
    chip: (count: number) => `${fmtInt(count)} rerouted`,
    agent: (answered: number, requests: number) => `≈${fmtInt(answered)} of ${fmtInt(requests)} requests were answered by a different model than requested. Cost uses the model that answered. Usual causes: a gateway or proxy (ANTHROPIC_BASE_URL) remapping models, or Claude Code's automatic fallback. Run \`claude-manager doctor\`.`,
  },
  {
    hint: "Proxy atau gateway (ANTHROPIC_BASE_URL) mungkin mengganti model. Jalankan `claude-manager doctor`.",
    columnNote: "Porsi permintaan yang dijawab model lain dari yang diminta",
    served: (requested, served) => `Diminta ${requested}, dijawab ${served}.`,
    of: (count, total) => `${fmtInt(count)} dari ${fmtInt(total)} dialihkan`,
    mark: (count, total) => `${fmtInt(count)} dari ${fmtInt(total)} permintaan dialihkan.`,
    chip: (count) => `${fmtInt(count)} dialihkan`,
    agent: (answered, requests) => `≈${fmtInt(answered)} dari ${fmtInt(requests)} permintaan dijawab model lain dari yang diminta. Biaya memakai model yang menjawab. Penyebab umum: gateway atau proxy (ANTHROPIC_BASE_URL) mengganti model, atau fallback otomatis Claude Code. Jalankan \`claude-manager doctor\`.`,
  },
);

/** `REROUTE_HINT` and `REROUTE_COLUMN_NOTE` as shown, in the interface's language. */
export const rerouteHint = (): string => SAY().hint;
export const rerouteColumnNote = (): string => SAY().columnNote;

/** Tooltip text: what the client asked for vs what actually answered. */
export const rerouteNote = (requested: string, served: string) => `${SAY().served(fmtModel(requested), fmtModel(served))} ${rerouteHint()}`;

/** "12 of 40 rerouted" summary for a count and the request total it is out of. */
export const fmtRerouted = (count: number, total: number) => SAY().of(count, total);

/** Tooltip of an aggregate marker (session, role); null when nothing was rerouted, so no marker is drawn. */
export const rerouteMarkNote = (count: number, total: number): string | null =>
  count > 0 ? `${SAY().mark(count, total)} ${rerouteHint()}` : null;

/** Chip label: "3 rerouted". */
export const rerouteChipLabel = (count: number) => SAY().chip(count);

/** Tooltip of an agent's Rerouted cell: how many of its requests another model answered, and the usual causes. */
export const agentRerouteNote = (pct: number, requests: number): string => SAY().agent(Math.round((requests * pct) / 100), requests);

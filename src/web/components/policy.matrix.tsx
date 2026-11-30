import { CellWriteFeedback } from "@/components/policy.cell.notice.tsx";
import { Panel } from "@/components/panel.tsx";
import { PolicyCell } from "@/components/policy.cell.tsx";
import { RoleBadge } from "@/components/role.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import type { RoleMeta } from "@/lib/color.tokens.ts";
import { useApi } from "@/lib/api.client.ts";
import { AUTHORITY_PATH, type AuthorityResponse, cellOverlay } from "@/lib/authority.client.ts";
import { cellKey, useCellWrite } from "@/lib/policy.cell.write.ts";
import { CAP_HEAD, CAP_PLAIN, CAP_TIP, countLine, rowsForDisplay, summarizeRow } from "@/lib/policy.matrix.ts";
import { OUTSIDE_OFF_NOTE } from "@/lib/agent.outside.ts";
import { NO_APPLY_TITLE } from "@/lib/policy.status.ts";
import { PRIVACY_HIDDEN, usePrivacy } from "@/lib/privacy.ts";
import { PRESET_LABEL, presetRow } from "@/lib/policy.legacy.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { Capability, Decision, PolicyResponse, PolicyRow } from "../../server/policy.types.ts";

const TH = "px-1.5 py-2 text-left text-xs font-medium text-muted-foreground";
export const MATRIX_TITLE = "What each agent may do";
export const MATRIX_INTRO = "Your choices are final. Push, Secrets and Change claude-manager settings start as Ask or Block — change them like any other cell.";
const KIND_NOTE: Record<string, string> = { main: "your own session", unknown: "built-in and other agents" };
/** Main-row note while `mainUsesAgentRow` is on (the default): `claude --agent manager` reads the manager row instead. */
export const MAIN_AGENT_NOTE = "Your own session: uses the manager row when started as the manager";
const noteOf = (p: PolicyResponse, kind: string): string | undefined =>
  kind === "main" && p.config?.mainUsesAgentRow !== false ? MAIN_AGENT_NOTE : KIND_NOTE[kind];
/** Row-header note listing a row's extraPaths; changed with the CLI only (`policy set-paths`). */
export const EXTRA_PATHS_NOTE = "Also allowed outside the project:";
/** The row whose "off" is spelled out: its list was a default once, so a bare row reads as a bug. */
const STEWARD_ROW = "steward";
export function ExtraNote({ r, hidden }: { r: PolicyRow; hidden?: boolean }) {
  if (!r.extraPaths) return r.row === STEWARD_ROW ? <span className="mt-0.5 block text-[11px] text-muted-foreground">{OUTSIDE_OFF_NOTE}</span> : null;
  return (
    <span className="mt-0.5 block max-w-48 break-words text-[11px] text-muted-foreground" title={`Change it: claude-manager policy set-paths ${r.row} <glob,...|none|default>`}>
      {EXTRA_PATHS_NOTE} {hidden || r.extraPaths.hidden !== undefined ? PRIVACY_HIDDEN : <code>{r.extraPaths.globs.join(", ")}</code>}
    </span>
  );
}

/** Column header: the short name; Settings carries its full name as a tooltip. */
function Head({ cap }: { cap: Capability }) {
  const tip = CAP_TIP[cap];
  if (!tip) return <>{CAP_HEAD[cap]}</>;
  return <Tooltip focusable className="outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" content={tip}><span className="underline decoration-dotted underline-offset-2">{CAP_HEAD[cap]}</span></Tooltip>;
}

interface Props {
  policy: PolicyResponse; editable: boolean; roles?: readonly RoleMeta[];
  /** A cell was saved: the page refetches. */
  onChanged: () => void;
  onFailure: (e: unknown) => void;
  /** Refetches the temporary permissions when it changes. */
  tick?: number;
}

/** Matrix editor: rows × capabilities; each change saves at once with "Saved · Undo" (Allow on Push/Secrets/Settings confirms first). */
export function PolicyMatrix({ policy, editable, roles, onChanged, onFailure, tick = 0 }: Props) {
  const overlays = useApi<Pick<AuthorityResponse, "overlays">>(AUTHORITY_PATH, {}, tick).data?.overlays ?? [];
  const privacy = usePrivacy(tick) !== false; // globs stay hidden until privacy mode is known to be off
  const w = useCellWrite(policy.etag, onChanged, onFailure);
  const lock = policy.can_apply || !editable ? undefined : NO_APPLY_TITLE;
  const tiers = Object.fromEntries((roles ?? []).map((r) => [r.name, r.tier]));
  const presetName = policy.config?.preset ?? "balanced";
  const rows = rowsForDisplay(policy.rows, tiers);
  const cell = (r: PolicyRow, c: Capability) => (
    <PolicyCell row={r} cap={c} preset={{ label: PRESET_LABEL[presetName], decision: presetRow(presetName, r.row, r.kind, tiers[r.row])[c] }}
      overlay={cellOverlay(overlays, r.row, c)} editable={editable && policy.can_apply} lockTitle={lock} busy={w.busy} shown={w.shown[cellKey(r.row, c)]}
      onChange={(to: Decision) => w.change({ row: r.row, cap: c, from: r.cells[c].decision, to })} />
  );

  return (
    <Panel title={MATRIX_TITLE}>
      <p className="text-xs text-muted-foreground">{MATRIX_INTRO}</p>
      <CellWriteFeedback w={w} />
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead><tr><th className={TH}>Agent</th>{CAPABILITIES.map((c) => <th key={c} className={TH}><Head cap={c} /></th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.row} className="border-t">
                <th scope="row" className="border-t px-2 py-1.5 text-left font-normal">
                  <RoleBadge role={r.row} roles={roles} />
                  {noteOf(policy, r.kind) && <span className="mt-0.5 block max-w-40 text-[11px] text-muted-foreground">{noteOf(policy, r.kind)}</span>}
                  <ExtraNote r={r} hidden={privacy} />
                </th>
                {CAPABILITIES.map((c) => <td key={c} className="border-t px-1 py-1.5">{cell(r, c)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col gap-2 md:hidden">
        {rows.map((r) => (
          <details key={r.row} className="rounded-md border">
            <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
              <RoleBadge role={r.row} roles={roles} />
              <span className="text-xs text-muted-foreground">{countLine(r)}</span>
              <span className="basis-full text-[11px] text-muted-foreground">{summarizeRow(r)}</span>
              {r.kind === "main" && noteOf(policy, r.kind) === MAIN_AGENT_NOTE && <span className="basis-full text-[11px] text-muted-foreground">{MAIN_AGENT_NOTE}</span>}
              {(r.extraPaths || r.row === STEWARD_ROW) && <span className="basis-full"><ExtraNote r={r} hidden={privacy} /></span>}
            </summary>
            <ul className="flex flex-col divide-y border-t">
              {CAPABILITIES.map((c) => (
                <li key={c} className="flex items-center justify-between gap-2 px-3 py-1">
                  <span className="text-sm">{CAP_PLAIN[c]}</span>
                  {cell(r, c)}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </Panel>
  );
}

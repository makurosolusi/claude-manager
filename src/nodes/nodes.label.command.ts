import { CliError } from "../cli.error.ts";
import { addHostLabel, MAX_HOST_LABELS } from "./remotes.names.ts";

// `nodes label <label>` on a remote: lets this dashboard answer to http://<label>.localhost:<port> through a tunnel. The laptop runs it over ssh.

/** The usage lines of `nodes label`, part of the `nodes` usage. */
export const LABEL_USAGE = `  nodes label <label>                                                 (owner only; remotes add/edit/tunnel run it)
      Lets this dashboard answer to http://<label>.localhost:<port> through a tunnel (the newest ${MAX_HOST_LABELS} labels are kept).`;

/** Runs `nodes label`; the caller has checked the owner. `json` prints `{labels}`. */
export function runLabel(positionals: string[], json: boolean): number {
  if (positionals.length !== 1) throw new CliError(`nodes label: expected one <label>\n${LABEL_USAGE}`);
  const labels = addHostLabel(positionals[0]!);
  console.log(json ? JSON.stringify({ labels }) : `This dashboard answers to ${positionals[0]}.localhost through a tunnel.`);
  return 0;
}

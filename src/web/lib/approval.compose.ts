import { words } from "../../lang/lang.ts";
import { nameOf, type Act } from "./approval.rules.ts";
import { VERB } from "./approval.codes.ts";
import type { Word } from "./approval.shell.ts";

// `docker compose … down` in words, and nothing else of compose. With `-v` the stored data goes with the services.

const SAY = words(
  { stop: (name: string | null) => (name ? `Stop the ${name} services` : "Stop the services"), andData: " and delete their stored data" },
  { stop: (name) => (name ? `Hentikan layanan ${name}` : "Hentikan layanan"), andData: " dan hapus data tersimpannya" },
);

/** Options before `down` that take a value. */
const GLOBAL = /^(-f|--file|-p|--project-name|--env-file|--profile|--ansi)$/;
const DOWN_FLAGS = /^(-v|-t\d*|--(volumes|remove-orphans|timeout(=\d+)?))$/;

/** The act of `name args` when it takes compose services down, else null. */
export function composeDown(name: string, args: readonly Word[]): Act | null {
  const ws = name === "docker-compose" ? args : name === "docker" && args[0]?.text === "compose" ? args.slice(1) : null;
  if (!ws) return null;
  let project: Word | undefined, file: Word | undefined, i = 0;
  for (; ws[i]?.text.startsWith("-"); i++) {
    const [flag, joined] = ws[i]!.text.split("=");
    if (!GLOBAL.test(flag!)) return null;
    const value = joined === undefined ? ws[++i] : { ...ws[i]!, text: joined };
    if (flag === "-p" || flag === "--project-name") project = value;
    else if (flag === "-f" || flag === "--file") file ??= value;
  }
  // The number after "-t" is its value, not a word of its own.
  const rest = ws.slice(i + 1).filter((w, n, all) => !/^(-t|--timeout)$/.test(all[n - 1]?.text ?? ""));
  if (ws[i]?.text !== "down" || !rest.every((w) => DOWN_FLAGS.test(w.text))) return null;
  const named = project ?? file;
  const what = named ? nameOf(named) : null;
  const data = rest.some((w) => w.text === "-v" || w.text === "--volumes");
  const say = (lang: "en" | "id") => SAY(lang).stop(what) + (data ? SAY(lang).andData : "");
  return { say: say("en"), id: say("id"), verb: data ? VERB.delete : VERB.stop, rank: data ? 83 : 42, final: data };
}

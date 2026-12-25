import { isSentBack, sameActor, testPassed } from "./rules.state.ts";
import { appendEvent, readHistory } from "./store.history.ts";
import { listVersions } from "./store.paths.ts";
import { hashFiles, loadVersion } from "./store.read.ts";
import type { HistoryEvent, LoadedVersion, ManifestInput, ToolCase, ToolManifest } from "./store.types.ts";
import { recordHistory } from "./toolbox.history.state.ts";
import { actorOf, checkHistory, claim, isStored, Refused, toolProject } from "./toolbox.host.checks.ts";
import { maskArgs } from "./toolbox.runs.ts";

// An independent worker's verdict on one stored version. It is about the content: a version's hash holds its number, so
// the same content under another number is found by hashing it once more with that number.

const NEW_CONTENT = "a new version with changed content is needed";

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`; // as the store writes tool.json

/** Every recorded version with exactly this content. */
function versionsLike(events: HistoryEvent[], files: Record<string, string>, manifest: ToolManifest): number[] {
  return events
    .filter((e) => e.event === "created" && e.sha256 === hashFiles({ ...files, "tool.json": json({ ...manifest, version: e.version }) }))
    .map((e) => e.version);
}

/** Refuses content that a reviewer of this project sent back before, proposed again under a new number. */
export function checkNotSentBack(events: HistoryEvent[], project: string, { id, purpose, group, usedBy, args, timeoutS, reach }: ManifestInput, files: Record<string, string>, cases: ToolCase[]): void {
  const back = events.filter((e) => e.event === "created" && e.project === project && isSentBack(events, e.version));
  if (!back.length) return;
  const last = listVersions(id).at(-1);
  if (!last) throw new Refused(`the stored versions of tool ${id} are gone, so it cannot be told whether this content was sent back before.`);
  const { uid } = loadVersion(id, last).manifest;
  const manifest: ToolManifest = { v: 1, id, uid, version: 1, purpose, group, usedBy, args, timeoutS, reach };
  const same = versionsLike(back, { ...files, "cases.json": json(cases) }, manifest).at(0);
  if (same) throw new Refused(`this exact content was already sent back as ${id} v${same}; ${NEW_CONTENT}.`);
}

interface Verdict { id: string; version: number; sha: string; ok: boolean; why: string }

function parseReview(words: string[]): Verdict {
  const [, id = "", versionFlag, n = "", shaFlag, sha = "", answer, whyFlag, why] = words;
  const shaped = words.length === 9 && versionFlag === "--version" && /^[1-9]\d{0,8}$/.test(n) && shaFlag === "--sha"
    && (answer === "--ok" || answer === "--back") && whyFlag === "--why" && !!why?.trim();
  if (!shaped) throw new Refused("the command is not in the form `tools review <id> --version <n> --sha <sha256> --ok|--back --why \"<text>\"`.");
  return { id, version: Number(n), sha, ok: answer === "--ok", why: why! };
}

/** Records the verdict; synchronous from the permit to the last line, so nothing changes in between. */
export function review(argv: unknown, cwd: unknown): { id: string; version: number; ok: boolean } {
  const { permit, words } = claim("review", argv, cwd);
  if (!permit.agentId || permit.agentType !== "reviewer") throw new Refused("only a reviewer worker may judge a tool.");
  const { id, version, sha, ok, why } = parseReview(words);
  if (permit.id !== id || permit.version !== version) throw new Refused("the permit was given for another tool or version.");
  const project = toolProject(permit.cwd);
  const madeHere = (v: number, all: HistoryEvent[]) => all.some((e) => e.event === "created" && e.version === v && e.project === project);
  // Before anything else is looked at: the answer is the same for a tool of another project and for none.
  if (!madeHere(version, readHistory(id).events)) throw new Refused(`no tool ${id} version ${version}; see \`claude-manager tools list\`.`);
  const events = checkHistory(id);
  let loaded: LoadedVersion;
  try {
    loaded = loadVersion(id, version);
  } catch (err) {
    throw new Refused(`${(err as Error).message}.`);
  }
  if (loaded.sha256 !== sha) throw new Refused(`that is not the sha256 of tool ${id} v${version} as stored; read the stored version again and review that one.`);
  if (!isStored(permit, loaded, events)) throw new Refused(`tool ${id} v${version} is not what was checked when the command was allowed.`);

  const by = actorOf(permit);
  const same = versionsLike(events, loaded.files, loaded.manifest);
  if (events.some((e) => e.event === "created" && same.includes(e.version) && sameActor(e.by, by))) {
    throw new Refused("you wrote this content, so another reviewer has to judge it.");
  }
  const here = same.filter((v) => madeHere(v, events));
  if (!testPassed(events, version)) throw new Refused(`the last test of tool ${id} v${version} did not pass or there is none; run \`claude-manager tools test ${id} --version ${version}\` first.`);
  if (ok && here.some((v) => isSentBack(events, v))) throw new Refused(`this exact content was already sent back; ${NEW_CONTENT}.`);

  // A "back" goes on every version made here with this content, the named one last: cut short, it can only block too much.
  const marked = ok ? [version] : [...here.filter((v) => v !== version), version];
  for (const v of marked) {
    const { sha256, reach } = events.find((e) => e.event === "created" && e.version === v)!;
    try {
      recordHistory(id, (announce) => appendEvent({ id, version: v, event: "reviewed", by, project, why, sha256, reach, ok }, announce));
    } catch (err) {
      throw new Refused(`the review was not saved: ${maskArgs([(err as Error).message])}.`);
    }
  }
  return { id, version, ok };
}

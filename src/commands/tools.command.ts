import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import { MAX_LINE_BYTES } from "../host/host.socket.io.ts";
import type { HostCall } from "../host/host.types.ts";
import { readToolFolder } from "../toolbox/toolbox.folder.ts";
import { OUTPUT_HIDDEN, type ToolCaseReply, type ToolRefusal, type ToolRunReply, type ToolTestReply } from "../toolbox/toolbox.host.types.ts";
import type { Command } from "./command.types.ts";
import { asData, listText, runsText, showText, survivorsText } from "./tools.view.ts";

/** The exit code of every refusal; a tool that ran gives its own. */
export const REFUSED_EXIT = 125;
/** Room in a socket line for the envelope around a proposed tool. */
const LINE_MARGIN = 4096;

const USAGE = `Usage:
  claude-manager tools list [--json]                         the shared toolbox
  claude-manager tools show <id> [--version <n>] [--code]    one tool: what it does, its reach, its history
  claude-manager tools runs [<id>]                           what ran lately
  claude-manager tools run <id> [--version <n>] -- [args...]  run a tool, confined (its own arguments after --)
  claude-manager tools test <id> [--version <n>]             run its test cases on an empty scratch project
  claude-manager tools propose <dir> --why "<text>"          store a new version from an absolute folder (toolsmith only)
  claude-manager tools review <id> --version <n> --sha <sha256> --ok|--back --why "<text>"
                                                             judge a stored version (reviewer only; sha256 from \`tools show\`)
  claude-manager tools need "<words>"                        say which tool you miss: one line, no code

Run one as a plain command of its own. A tool may run for 10 minutes: raise the shell's timeout for long ones.

Examples:
  claude-manager tools list
  claude-manager tools show my-tool --code
  claude-manager tools run my-tool -- --out report.txt`;

class Refusal extends Error {}

const refusal = (why: string) => new Refusal(`${why} Nothing ran.`);

function hostRefusal(r: ToolRefusal): Refusal {
  if (!r.ran) return refusal(r.refused);
  return new Refusal(`${r.refused} It had already started${r.mayChange ? ", so it may have changed files" : ""}.${r.survivors ? ` ${survivorsText(r.survivors)}` : ""}`);
}

/** Sends one tool verb; every way it can fail becomes a plain sentence. */
async function send<T>(req: HostCall): Promise<T> {
  let result: T | ToolRefusal;
  try {
    result = await hostCall<T | ToolRefusal>(req);
  } catch (err) {
    if (err instanceof HostCallError && (err.status === 501 || err.message.startsWith("unknown verb"))) {
      throw refusal("the running claude-manager host is older than this command; restart it with `claude-manager host restart`.");
    }
    if (err instanceof HostDownError) {
      if (err.message.includes("is not running")) throw refusal("the claude-manager host is not running, and only it starts tools.");
      throw new CliError(`${err.message}. The tool may have run; see \`claude-manager tools runs\`.`);
    }
    throw err;
  }
  if (result && typeof result === "object" && "refused" in result) throw hostRefusal(result);
  return result as T;
}

function printRun(r: ToolRunReply): number {
  const output = [r.stdout, r.stderr && `--- stderr ---\n${r.stderr}`].filter(Boolean).join("\n");
  console.log(asData(`output of tool ${r.id} v${r.version}`, output));
  const notes = [`exit ${r.exitCode}`, `${r.ms} ms`, ...(r.truncated ? ["output cut at 24 KB per stream"] : []), ...(r.timedOut ? ["stopped at its time limit"] : [])];
  console.log(`${notes.join(", ")}; files it wrote stay for a day in ${r.workDir}`);
  if (r.survivors) console.log(survivorsText(r.survivors));
  return r.exitCode;
}

const exitText = (c: ToolCaseReply) =>
  c.exitCode === undefined ? `exit code ${c.exitExpected ? "as expected" : "not the expected one"}` : `exit ${c.exitCode}`;

function printTest(r: ToolTestReply): number {
  const lines = r.cases.flatMap((c) => [
    `case ${c.n}: ${c.ok ? "ok" : `FAILED (${exitText(c)}${c.timedOut ? ", timed out" : ""})`}`,
    ...(c.stdout ? [c.stdout] : []),
    ...(c.stderr ? [`--- stderr ---\n${c.stderr}`] : []),
  ]);
  console.log(asData(`test of tool ${r.id} v${r.version}`, lines.join("\n")));
  console.log(r.ok ? "All cases passed." : "Some cases failed.");
  if (r.hidden) console.log(OUTPUT_HIDDEN);
  if (r.survivors) console.log(survivorsText(r.survivors));
  return r.ok ? 0 : 1;
}

async function propose(argv: string[], cwd: string): Promise<number> {
  const [, folder = "", flag, why] = argv;
  if (argv.length !== 4 || !isAbsolute(folder) || flag !== "--why" || !why) throw refusal("use `claude-manager tools propose <absolute folder> --why \"<text>\"`.");
  let tool;
  try {
    tool = readToolFolder(folder);
  } catch (err) {
    throw refusal(`the folder cannot be read as a tool: ${(err as Error).message}.`);
  }
  const args = { argv, cwd, ...tool };
  if (Buffer.byteLength(JSON.stringify(args)) > MAX_LINE_BYTES - LINE_MARGIN) throw refusal("the tool is too large to send to the host.");
  const made = await send<{ id: string; version: number; sha256: string }>({ verb: "tools.propose", args });
  console.log(`Stored ${made.id} v${made.version} as a draft (sha256 ${made.sha256}). Try it with \`claude-manager tools test ${made.id}\`.`);
  return 0;
}

/** `--version n` for `show`. */
function versionOf(value: string | undefined): number {
  if (!/^[1-9]\d{0,8}$/.test(value ?? "")) throw new CliError(`--version needs a whole number\n${USAGE}`);
  return Number(value);
}

async function dispatch(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const cwd = process.cwd();
  if (sub === "run") return printRun(await send<ToolRunReply>({ verb: "tools.run", args: { argv, cwd } }));
  if (sub === "test") return printTest(await send<ToolTestReply>({ verb: "tools.test", args: { argv, cwd } }));
  if (sub === "propose") return propose(argv, cwd);
  if (sub === "review") {
    const done = await send<{ id: string; version: number; ok: boolean }>({ verb: "tools.review", args: { argv, cwd } });
    console.log(`Saved: ${done.id} v${done.version} ${done.ok ? "passed the review" : "was sent back; it needs changed content in a new version"}.`);
    return 0;
  }
  if (sub === "need") {
    const { told } = await send<{ seen: number; told: boolean }>({ verb: "tools.need", args: { argv, cwd } });
    console.log(`Noted.${told ? " Others asked for it too, so your manager is told." : ""} Go on without it.`);
    return 0;
  }
  if (sub === "archive" || sub === "restore") throw refusal(`\`tools ${sub}\` is not a command: only the owner decides that, on the Tools page.`);
  if (sub === "approve" || sub === "share") throw refusal(`\`tools ${sub}\` is not available to anybody yet.`);
  if (sub === "list" && rest.every((a) => a === "--json")) console.log(listText(rest.length > 0));
  else if (sub === "runs" && rest.length <= 1) console.log(runsText(rest[0]));
  else if (sub === "show" && rest[0]) {
    const at = rest.indexOf("--version");
    console.log(showText(rest[0], at < 0 ? undefined : versionOf(rest[at + 1]), rest.includes("--code")));
  } else throw new CliError(USAGE);
  return 0;
}

export const toolsCommand: Command = {
  name: "tools",
  summary: "The shared toolbox: list, show and run confined tools",
  usage: USAGE,
  async run(argv) {
    try {
      return await dispatch(argv);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      console.error(`claude-manager tools: ${err.message}`);
      return REFUSED_EXIT;
    }
  },
};

import { CliError } from "../cli.error.ts";
import type { Command } from "../commands/command.types.ts";
import { featureState } from "../features/features.map.ts";
import { type Feature, routeOf } from "../features/features.registry.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import type { GuideState, RowFacts } from "./guide.state.ts";
import { ACT_RULE, INTENTS, MOST_USED, TOPICS, topicOf } from "./guide.topics.ts";
import { examples, fill, synopses } from "./guide.usage.ts";

// Text of `claude-manager guide`, from the state, the topics and the registry. Pure.

const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
const listOr = (list: string[], none: string) => (list.length ? list.join(", ") : none);

function whoLines(s: GuideState): string[] {
  const agent = s.who.agent ? ` Agent: ${s.who.agent}.` : "";
  if (s.who.role === "owner") {
    return [`You are at the owner's terminal, outside any Claude Code session. Project: ${s.project}`, "The main Claude Code session someone starts here is the manager of the workers it starts."];
  }
  return [
    `You are the manager of this session's workers.${agent} Project: ${s.project}`,
    `This session was started ${s.who.started}${s.who.session ? ` (session ${s.who.session.slice(0, 8)})` : ""}. Workers report to you; you report to the owner, the person at the keyboard.`,
    "Exception: if another agent started you with a brief, you are its worker. Report blocks to it; don't grant.",
  ];
}

const rowLine = (r: RowFacts, s: GuideState) => {
  const need = r.asks.filter((c) => s.protection.goesTo === "manager" && s.protection.delegate.caps.includes(c));
  const owner = r.asks.filter((c) => !need.includes(c));
  const parts = [need.length ? `you can grant: ${need.join(", ")}` : "", owner.length ? `needs the owner: ${owner.join(", ")}` : "", r.blocked.length ? `blocked by the owner: ${r.blocked.join(", ")}` : ""];
  return `  ${r.row}: ${parts.filter(Boolean).join("; ")}`;
};

function powerLines(s: GuideState): string[] {
  const p = s.protection;
  const always = "On your own: start, brief, check and stop workers, record decisions, save brain notes, read anything in the app.";
  const orders = "On the owner's order you may change anything in the app, settings included; every change of yours is recorded for them. Only theirs: answering approvals, pairing a phone, secret values.";
  if (p.mode === "unknown") return [always, orders, "Protection could not be read; run the doctor command."];
  const self = p.self ?? { row: "main", asks: [], blocked: [], allowed: [] };
  const asked = self.asks.filter((c) => !p.order.includes(c));
  const lines = [always, orders];
  if (!asked.length && !self.blocked.length) lines.push("claude-manager asks for and blocks nothing in your own calls; Claude Code's permission mode still applies.");
  if (asked.length) lines.push(`In your own calls the owner is asked for: ${asked.join(", ")}.`);
  if (self.blocked.length) lines.push(`Blocked for you by the owner: ${self.blocked.join(", ")}.`);
  if (p.order.length) lines.push(`The owner recorded an order in this session for: ${p.order.join(", ")}.`);
  if (!p.rows.length) lines.push("Your workers: claude-manager blocks nothing for them.");
  else lines.push(`Your workers (row: what stops; the rest runs). You may grant, at most ${p.delegate.maxTtlMin} min each: ${listOr(p.delegate.caps, "nothing")}`, ...p.rows.map((r) => rowLine(r, s)));
  return lines;
}

function stateLines(s: GuideState): string[] {
  const b = s.budget;
  const spent = b.spentTodayUsd === undefined ? "" : `, $${b.spentTodayUsd.toFixed(2)} spent today (${b.level})`;
  return [
    `Protection: ${s.protection.mode}`,
    `Sleep: ${s.sleep.on ? `on until ${clockOf(s.sleep.until!)} (${s.sleep.scope === "all" ? "every session" : "host managers"})` : "off"}`,
    `Budget: ${b.on ? `${[b.dailyUsd > 0 ? `$${b.dailyUsd} a day` : "", b.weeklyUsd ? `$${b.weeklyUsd} a week` : ""].filter(Boolean).join(", ")}${spent}` : "off"}`,
    `Host: ${s.host.running ? "running" : "not running (only background managers need it)"}; managers known: ${s.host.managers}`,
    `Versions: this ${s.versions.cli}${s.versions.live ? `, hooks run ${s.versions.live}` : ", not installed as a binary"}`,
    `Grants in force: ${listOr(s.grants.map((g) => `${g.row}.${g.cap} until ${clock(g.until)} (${g.by}, ${g.id.slice(0, 8)})`), "none")}`,
    ...s.problems.map((p) => `Problem: ${p}. Run: ${s.cli} doctor`),
  ];
}

/** The overview (`guide` with no topic). */
export function renderOverview(s: GuideState, commands: readonly Command[]): string {
  const ex = examples(commands);
  const one = (key: string) => (ex.has(key) ? [`  ${s.cli} ${ex.get(key)}`] : []);
  return [
    "# claude-manager",
    "Installs worker agents for Claude Code, lets one manager session run them, keeps notes and a decision log, and shows usage and cost. Everything is local.",
    "", "## Who you are", ...whoLines(s),
    "", "## Your workers", ...(s.workers.length ? s.workers.map((w) => `  ${w.id} ${w.type}: ${w.state}, idle ${w.idleMin} min`) : ["none in this session yet"]),
    "", "## Agents you can start (Agent tool, subagent_type)", ...s.agents.map((a) => `  ${a.name} (${a.tier}): ${a.about}`),
    ...(s.otherAgents.length ? [`  other agent files: ${s.otherAgents.join(", ")} (they run as the row "unknown")`] : []),
    "", "## Now", ...stateLines(s),
    "", "## What you can do", ...powerLines(s),
    "", "## When the owner asks", ACT_RULE,
    ...INTENTS.flatMap((i) => { const key = i.commands.find((k) => ex.has(k)); return key ? [`- ${i.ask}: \`${s.cli} ${ex.get(key)}\`. ${i.then}`] : []; }),
    "", "## Most used", ...MOST_USED.flatMap(one),
    "", "## More (run this before using a command, and use its syntax exactly)",
    `  ${s.cli} guide <topic|command>`,
    `  topics: ${Object.keys(TOPICS).join(", ")}`,
    `  commands: ${commands.map((c) => c.name).join(", ")}`,
    ...(s.cli === s.absoluteCli ? ["claude-manager is not on PATH here; use the full command shown above."] : []),
  ].join("\n");
}

export interface GuidePage { name: string; summary: string; text: string[]; examples: string[]; usage?: string }

/** The page of a feature found by the owner's words (the registry's glossary): its static line, its words and its commands. */
function featurePage(f: Feature, cli: string): GuidePage {
  const line = f.line(featureState()).replaceAll("claude-manager ", `${cli} `);
  const commands = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).filter((c) => c.startsWith(`${cli} `));
  return { name: f.id, summary: `owner words: ${f.words.join(", ")}`, text: [line], examples: commands };
}

/** One topic or command page; a command wins for its usage, a topic of the same name adds its advice. */
export function pageOf(words: readonly string[], cli: string, commands: readonly Command[]): GuidePage {
  const name = words.join(" ");
  const command = commands.find((c) => c.name === words[0]);
  const topicName = topicOf(name) ?? topicOf(words[0] ?? "");
  const topic = topicName ? TOPICS[topicName]! : undefined;
  const feature = command || topic ? undefined : routeOf(name);
  if (feature) return featurePage(feature, cli);
  if (!command && !topic) {
    throw new CliError(`no guide for "${name}". Topics: ${Object.keys(TOPICS).join(", ")}. Commands: ${commands.map((c) => c.name).join(", ")}\nTry: ${cli} guide`, 1, "not_found");
  }
  const all = examples(commands);
  const own = command ? synopses(command).filter((s) => words.length < 2 || s.key.startsWith(words.slice(0, 2).join(" "))).map((s) => fill(s)) : [];
  const related = (topic?.commands ?? []).flatMap((k) => all.get(k) ?? []);
  const lines = [...new Set([...(own.length ? own : []), ...related])].map((e) => `${cli} ${e}`);
  const text = topic && (!command || topicName === command.name || topic.aliases.includes(command.name)) ? topic.text : [];
  return { name: command?.name ?? topicName!, summary: command?.summary ?? topic!.summary, text, examples: lines, ...(command ? { usage: command.usage } : {}) };
}

export const renderPage = (p: GuidePage): string =>
  [`# ${p.name}: ${p.summary}`, ...p.text, "", "Examples that work as they are (replace the values):", ...p.examples.map((e) => `  ${e}`), ...(p.usage ? ["", p.usage] : [])].join("\n");

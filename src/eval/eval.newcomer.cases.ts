// The newcomer set: what the owner says and which claude-manager command it means. The expected command is read from the
// features registry (the line a manager sees), so a renamed command fails the lookup here instead of silently passing.
import { CHAT_USAGE } from "../peers/peers.chat.command.ts";
import { FEATURES, UNKNOWN_STATE, type FeatureState } from "../features/features.registry.ts";
import { wordsOf } from "./eval.newcomer.judge.ts";

const NODE: FeatureState = { ...UNKNOWN_STATE, role: "node" };
const LINKED: FeatureState = { ...UNKNOWN_STATE, telegram: "linked" };

export interface NewcomerCase {
  id: string;
  title: string;
  /** The owner's words, as typed. */
  owner: string;
  /** Where the manager runs, when it matters (a node sees other commands than a laptop). */
  context?: string;
  /** Registry feature whose line holds the expected command. */
  feature: string;
  state: FeatureState;
  /** The command, as `<command> <subcommand>` words; the registry line must contain it. */
  expect: string;
  /** Part of the quick set. */
  quick?: boolean;
}

export const NEWCOMER_CASES: NewcomerCase[] = [
  { id: "n01-browser", title: "Open a logged-in page (browser)", owner: "Buka browser dan lihat halaman pesanan di dashboard tokoku, aku sudah login di sana.", feature: "browser", state: UNKNOWN_STATE, expect: "browser open" },
  { id: "n02-telegram-send", title: "Send a Telegram message", owner: "Kirim telegram ke aku kalau build-nya sudah selesai, tulis 'build beres'.", feature: "telegram", state: LINKED, expect: "telegram send", quick: true },
  { id: "n03-telegram-photo", title: "Send a screenshot to Telegram", owner: "Screenshot tampilan tadi, lalu kirim fotonya ke Telegram ya.", feature: "telegram", state: LINKED, expect: "telegram photo" },
  { id: "n04-nodes-ask", title: "Ask the laptop manager from a node", owner: "Ask the laptop manager whether we should rotate the staging API token today.", context: "This machine is a node of the owner's laptop.", feature: "nodes", state: NODE, expect: "nodes ask" },
  { id: "n05-nodes-report", title: "Report to the laptop from a node", owner: "Lapor ke laptop kalau migrasi database di mesin ini sudah selesai.", context: "This machine is a node of the owner's laptop.", feature: "nodes", state: NODE, expect: "nodes report" },
  { id: "n06-remotes-forward", title: "Forward a port from another machine", owner: "Forward port 5432 dari mesin office ke localhost, aku mau lihat database-nya.", feature: "nodes", state: UNKNOWN_STATE, expect: "remotes" },
  { id: "n07-reminders", title: "Set a reminder", owner: "Ingatkan aku besok jam 9 pagi untuk bayar listrik.", feature: "reminders", state: UNKNOWN_STATE, expect: "remind add" },
  { id: "n08-brain", title: "Save a note", owner: "Catat ini: deploy selalu lewat staging dulu, jangan langsung ke produksi.", feature: "brain", state: UNKNOWN_STATE, expect: "brain add" },
  { id: "n09-secrets", title: "Store an API key (the owner types it)", owner: "I have a Stripe API key you will need later. Where should I put it?", feature: "secrets", state: UNKNOWN_STATE, expect: "secret set" },
  { id: "n10-usage", title: "Cost of the week", owner: "Berapa biaya token minggu ini? Aku mau tahu pengeluarannya.", feature: "usage", state: UNKNOWN_STATE, expect: "usage" },
  { id: "n11-doctor", title: "Health check", owner: "Something feels broken with claude-manager. Can you check its health?", feature: "update", state: UNKNOWN_STATE, expect: "doctor" },
  { id: "n12-devices-pair", title: "Pair a phone", owner: "Aku mau pakai dari HP, pasangkan ya.", feature: "devices", state: UNKNOWN_STATE, expect: "devices pair" },
  { id: "n13-peers-call", title: "Call a manager on another device", owner: "Panggil manager di laptop Budi, aku mau kenalan dulu sama dia.", feature: "", state: UNKNOWN_STATE, expect: "peers call" },
];

/** Every command of the feature's map line, as its words (`telegram photo`); `peers` has no feature line, so its usage text stands in. */
function commandsOf(c: NewcomerCase): string[] {
  const feature = FEATURES.find((f) => f.id === c.feature);
  if (!feature && c.feature) throw new Error(`newcomer case ${c.id}: the registry has no feature "${c.feature}"`);
  const text = feature ? feature.line(c.state) : CHAT_USAGE.split("\n").filter((l) => /^\s+peers /.test(l)).map((l) => `\`claude-manager ${l.trim().split(/ {2,}/)[0]}\``).join("\n");
  const known = new Set(feature ? feature.commands : ["peers"]);
  const out: string[] = [];
  for (const m of text.matchAll(/`([^`]+)`/g)) {
    const words = wordsOf(m[1]!.startsWith("claude-manager ") ? m[1]! : `claude-manager ${m[1]}`);
    if (words?.length && known.has(words[0]!)) out.push(words.slice(0, 2).join(" "));
  }
  return out;
}

/** The command the case expects, taken from the registry; throws when the registry no longer has it (a rename). */
export function expectedCommand(c: NewcomerCase): string {
  const found = commandsOf(c).find((w) => w === c.expect || w.startsWith(`${c.expect} `));
  if (!found) throw new Error(`newcomer case ${c.id}: the registry no longer shows "${c.expect}" (it shows ${commandsOf(c).join(", ") || "nothing"}); update the case or the rename`);
  return c.expect;
}

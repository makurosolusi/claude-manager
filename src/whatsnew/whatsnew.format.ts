import { CATEGORIES } from "./whatsnew.fragment.ts";
import { unlink, type NoteCategory, type NoteItem, type Release } from "./whatsnew.types.ts";

// Plain-text release notes for `claude-manager whatsnew`: the same items the dashboard's What's new page shows.

const LABEL: Record<NoteCategory, string> = { new: "New", improved: "Improved", fixed: "Fixed", breaking: "Breaking" };

/** Markdown links as plain words; a web address stays readable after its words. */
const words = (s: string) => unlink(s).replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/gi, "$1 ($2)");

const line = (i: NoteItem): string => {
  const links = i.links.map((l) => ` (${l.href})`).join("");
  const body = i.body ? ` ${words(i.body.replace(/\n/g, " "))}` : "";
  return `  * ${words(i.title)}.${body}${links}`;
};

/** One release as text: a header, pinned highlights first, then the rest by category. */
export function formatRelease(r: Release): string {
  const header = r.version === null ? `== Unreleased (built ${r.date ?? "unknown"}) ==` : `== ${r.version}${r.date ? ` (${r.date})` : ""} ==`;
  const out = [header];
  const pinned = r.items.filter((i) => i.highlight);
  if (pinned.length) out.push("Highlights:", ...pinned.map(line));
  for (const c of CATEGORIES) {
    const items = r.items.filter((i) => i.category === c && !i.highlight);
    if (items.length) out.push(`${LABEL[c]}:`, ...items.map(line));
  }
  return out.join("\n");
}

/** Releases as text, separated by a blank line; a short sentence when there are none. */
export function formatText(releases: Release[]): string {
  return releases.length ? releases.map(formatRelease).join("\n\n") : "No release notes to show.";
}

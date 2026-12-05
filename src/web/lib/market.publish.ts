import type { AgentPreview, AgentPublishResult } from "../../market/market.publish.ts";
import type { PackPreview, PackPublishResult } from "../../market/market.publish.pack.ts";
import type { PublishedBadge, PublishedResponse } from "../../server/market.published.api.ts";
import type { ToneKey } from "./color.tokens.ts";
import { sendJson } from "./api.write.ts";
import { MARKET_API } from "./market.view.ts";

// The publish flow's calls and labels (PLAN/plan.market-publish.md). The token goes to the server once and never comes back.

export type PublishTarget = { kind: "agent"; local: string } | { kind: "pack"; local: string };
export type Preview = AgentPreview | PackPreview;
export type PublishResult = AgentPublishResult | PackPublishResult;
export type { PublishedBadge, PublishedResponse };

/** What the owner may set before the dry run. */
export interface PublishForm { market?: string; slug: string; title: string; summary: string; category: string; tags: string; license: string; changelog: string; major: boolean }

/** Where agent-market shows a listing (its src/web/lib/path.route.ts). */
export const listingHref = (market: string, kind: PublishTarget["kind"], id: string): string => `${market}/${kind === "pack" ? "divisions" : "market"}/${id}`;
export const publishedPath = (market?: string): string => `${MARKET_API}/published${market ? `?market=${encodeURIComponent(market)}` : ""}`;
const NO_ETAG = ""; // these routes take no If-Match: the previewSha is the guard

/** The request body: the target, the non-empty listing fields, and the flags. */
export function publishBody(target: PublishTarget, f: PublishForm, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const text = (v: string) => (v.trim() ? v.trim() : undefined);
  const tags = f.tags.split(",").map((t) => t.trim()).filter(Boolean);
  return {
    [target.kind === "agent" ? "agent" : "division"]: target.local, market: f.market, slug: text(f.slug), category: text(f.category), license: text(f.license), changelog: text(f.changelog),
    ...(target.kind === "agent" ? { title: text(f.title), summary: text(f.summary) } : {}), ...(tags.length ? { tags } : {}), major: f.major || undefined, ...extra,
  };
}

/** The dry run; with `link` it targets the owner's existing agent of that name and shows the version that will really go up. */
export const dryRun = (target: PublishTarget, f: PublishForm, link = false) =>
  sendJson<{ preview: Preview; previous?: string | null }>("POST", `${MARKET_API}/publish`, publishBody(target, f, { dryRun: true, link: link || undefined }), NO_ETAG);
export const confirmPublish = (target: PublishTarget, f: PublishForm, previewSha: string, link = false) =>
  sendJson<{ result: PublishResult }>("POST", `${MARKET_API}/publish`, publishBody(target, f, { previewSha, link: link || undefined }), NO_ETAG).then((r) => r.result);
export const saveToken = (market: string, token: string) => sendJson<{ token: PublishedResponse["token"] }>("PUT", `${MARKET_API}/token`, { market, token }, NO_ETAG);
export const clearToken = (market: string) => sendJson<{ removed: boolean }>("DELETE", `${MARKET_API}/token`, { market }, NO_ETAG);

/** Badge text and tone for one published item; null when the item was never published from here. */
export function badgeOf(b: PublishedBadge | undefined): { label: string; tone: ToneKey } | null {
  if (!b) return null;
  switch (b.state) {
    case "review": return { label: `In review v${b.version}`, tone: "warning" };
    case "changed": return { label: `Changed since v${b.version}`, tone: "info" };
    case "missing": return { label: "Not on the market any more", tone: "danger" };
    default: return { label: `Published v${b.version}`, tone: "success" };
  }
}

/** One line for a publish result; `link` offers "Link to existing", `wait` is seconds to wait. */
export function outcomeOf(r: PublishResult): { text: string; tone: ToneKey; link?: boolean; wait?: number | null; url?: string } {
  switch (r.outcome) {
    case "published": return "status" in r && r.status === "review"
      ? { text: `${r.id} v${r.version} is waiting for review on the market.`, tone: "warning" }
      : { text: `Published ${r.id} v${r.version}.`, tone: "success" };
    case "unchanged": return { text: `Nothing to publish: ${r.id} v${r.version} is current.`, tone: "neutral" };
    case "pending": return { text: `Waiting for review (${r.waiting.length}): ${r.waiting.join(", ")}. Publish again once they are approved; it resumes.`, tone: "warning" };
    case "rate_limited": return { text: `The market asked to slow down.${r.published.length ? ` Already up: ${r.published.join(", ")}.` : ""} Publish again later; it resumes.`, tone: "warning", wait: r.retryAfterSec };
    case "slug_taken": return { text: `You already have "${r.slug}" on this market. Link to it to publish this as its next version.`, tone: "info", link: true };
  }
}

/** Seconds as "3 min" / "45 s". */
export const waitText = (sec: number): string => (sec >= 60 ? `${Math.ceil(sec / 60)} min` : `${sec} s`);

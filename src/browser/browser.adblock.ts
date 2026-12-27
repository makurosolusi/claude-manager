import { MANAGERS_DEFAULTS, managersSettings } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";

// Ad and tracker blocking for the browsers agents start (docs/plans/browser-speed-t2019.md, part 2).

/**
 * Hosts that only serve ads or tracking; their subdomains go with them. Never add a company's own site, a login, a
 * captcha, a payment or a consent tool (connect.facebook.net also serves the log-in button).
 */
const AD_HOSTS = [
  "doubleclick.net", "googlesyndication.com", "googletagservices.com", "googleadservices.com", "adservice.google.com",
  "google-analytics.com", "googletagmanager.com", "analytics.tiktok.com", "clarity.ms", "scorecardresearch.com",
  "criteo.net", "cdn.taboola.com", "trc.taboola.com", "widgets.outbrain.com", "a.teads.tv", "adnxs.com",
  "rubiconproject.com", "pubmatic.com", "amazon-adsystem.com", "innity.net", "gliastudio.com",
];

export const AD_BLOCK_NOTE = "Ads and trackers are blocked here; if a page needs them, open it again with --with-ads.";

/** True for a listed host or a subdomain of one; any case, with or without a port. */
export function isAdHost(host: string): boolean {
  const name = host.toLowerCase().replace(/:\d*$/, "").replace(/\.$/, "");
  return AD_HOSTS.some((h) => name === h || name.endsWith(`.${h}`));
}

/** Chrome's flag that makes every listed host fail to resolve. */
export const adBlockArg = (): string => `--host-resolver-rules=${AD_HOSTS.flatMap((h) => [`MAP ${h} ~NOTFOUND`, `MAP *.${h} ~NOTFOUND`]).join(", ")}`;

/** The `browserBlockAds` setting; on when config.json cannot be read, so an open never fails on it (doctor reports it). */
export function adBlockOn(): boolean {
  try {
    return managersSettings(loadConfigSync()).settings.browserBlockAds;
  } catch {
    return MANAGERS_DEFAULTS.browserBlockAds;
  }
}

/** Why a listed address did not open, or null when `address` (with or without a scheme) is not on a listed host. */
export function blockedOpenError(address: string): string | null {
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`).hostname;
  } catch {
    return null; // not an address: agent-browser's own error stands
  }
  return isAdHost(host) ? `${host} is blocked here as an ad or tracker host; open it with \`claude-manager browser open <url> --with-ads\`.` : null;
}

// agent-browser 0.45.1 writes its network and page-error lines right under the observation header, before the page tree.
const OBSERVED_REPORT_RE = /^(observation r\d+ [^\n]*\n)((?:(?:network|page error): [^\n]*(?:\n|$))+)/m;
const FAILED_REQUEST_RE = /^network: failed \S+ (?:[a-z]+:\/\/)?([^/\s]+)[^\n]*(?:\n|$)/gim;

/**
 * An `--observe` output without agent-browser's failed-request lines of listed hosts: blocking them is no trouble of
 * the page's. Everything else stays, so page text that reads like such a line is never lost.
 */
export const dropBlockedFailures = (out: string): string =>
  out.replace(OBSERVED_REPORT_RE, (_, header: string, report: string) => header + report.replace(FAILED_REQUEST_RE, (line, host: string) => (isAdHost(host) ? "" : line)));

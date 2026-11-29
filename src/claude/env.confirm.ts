// Pure rule shared by the server (env.write.ts) and the page (claude.env.tsx): which env names need `confirm: true`. No imports,
// so the browser bundle can use it.

/** Names that redirect traffic, add request headers or change TLS trust without matching a suffix; compared upper-cased. */
const CONFIRM_NAMES = new Set([
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "CLAUDE_CODE_ENABLE_TELEMETRY",
  "OTEL_LOG_USER_PROMPTS", "OTEL_EXPORTER_OTLP_HEADERS", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
  // Package registries: a changed index installs packages from another server. npm_config_registry is denied outright
  // (settings.keys.ts denies the NPM_CONFIG_ prefix), so it never reaches this check.
  "PIP_INDEX_URL", "UV_INDEX_URL", "BUN_CONFIG_REGISTRY", "YARN_NPM_REGISTRY_SERVER",
]);
const CONFIRM_SUFFIX_RE = /_(?:BASE_URL|PROXY|ENDPOINT)$/;
/** NO_PROXY only lists hosts that skip the proxy; it redirects nothing. */
const NO_PROXY = "NO_PROXY";

/** True for a name whose value redirects requests or telemetry, or changes TLS trust: setting it needs confirmation. */
export function needsConfirm(name: string): boolean {
  const up = name.toUpperCase();
  return up !== NO_PROXY && (CONFIRM_NAMES.has(up) || CONFIRM_SUFFIX_RE.test(up));
}

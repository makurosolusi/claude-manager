const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when this page was opened on the computer that runs claude-manager. */
export const isLoopbackHost = (hostname: string): boolean => LOOPBACK.has(hostname);

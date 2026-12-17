// How the owner reaches a dashboard on another machine (a VPS): the ssh tunnel hint, and whether an address is on the public internet.

type Env = Record<string, string | undefined>;

/** Placeholders for what the environment does not tell us. */
const SERVER_PLACEHOLDER = "<server ip>";
const USER_PLACEHOLDER = "user";
const REMOTE_NAME = "vps";
/** `SSH_CONNECTION` is "<client ip> <client port> <server ip> <server port>". */
const SSH_SERVER_FIELD = 2;
const SSH_FIELDS = 4;

/** The address the owner connected to over ssh, from the third field of `SSH_CONNECTION`; undefined outside an ssh session. */
export function sshServerIp(env: Env): string | undefined {
  const fields = (env.SSH_CONNECTION ?? "").trim().split(/\s+/);
  return fields.length === SSH_FIELDS ? fields[SSH_SERVER_FIELD] : undefined;
}

/** Lines telling the owner how to open this machine's dashboard from a laptop or phone: an ssh -L, and the `remotes add` for the laptop. */
export function tunnelHint(port: number, env: Env = process.env): string[] {
  const target = `${env.USER || USER_PLACEHOLDER}@${sshServerIp(env) ?? SERVER_PLACEHOLDER}`;
  return [
    "this machine has no desktop; reach the dashboard from your laptop:",
    `  ssh -N -L ${port}:127.0.0.1:${port} ${target}   then open http://127.0.0.1:${port}`,
    `  or, once, on the laptop: claude-manager remotes add ${REMOTE_NAME} --ssh ${target}`,
  ];
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MAPPED_V4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

/** True for an address on the public internet: not loopback, private (RFC 1918), link-local, CGNAT (100.64/10) or IPv6 ULA (fc00::/7). */
export function isPublicAddress(address: string): boolean {
  const addr = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = MAPPED_V4.exec(addr);
  if (mapped) return isPublicAddress(mapped[1]!);
  const v4 = IPV4.exec(addr);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const private4 = a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    return !private4;
  }
  if (!addr.includes(":")) return false; // a name, not an address
  return !(addr === "::1" || addr === "::" || addr.startsWith("fe80:") || /^f[cd][0-9a-f]{0,2}:/.test(addr));
}

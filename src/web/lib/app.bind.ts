import { isLoopbackHost } from "@/components/devices.pair.tsx";

/** Footer text for the address this page was opened on: loopback is "Local only", anything else says the dashboard is reachable from the network. */
export function bindNote(hostname: string, port: string): string {
  const addr = port ? `${hostname}:${port}` : hostname;
  return isLoopbackHost(hostname) ? `Local only · ${addr}` : `Network · ${addr}`;
}

import { isLoopbackHost } from "@/components/devices.pair.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { local: (addr: string) => `Local only · ${addr}`, network: (addr: string) => `Network · ${addr}` },
  { local: (addr) => `Hanya di komputer ini · ${addr}`, network: (addr) => `Jaringan · ${addr}` },
);

/** Footer text for the address this page was opened on: loopback is "Local only", anything else says the dashboard is reachable from the network. */
export function bindNote(hostname: string, port: string): string {
  const addr = port ? `${hostname}:${port}` : hostname;
  return isLoopbackHost(hostname) ? SAY().local(addr) : SAY().network(addr);
}

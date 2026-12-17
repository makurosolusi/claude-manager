import { deviceIdOf, verify } from "./peers.crypto.ts";

// Keys a device announces through the relay: the relay is not trusted, so each is checked before anyone encrypts to it.

/** What the relay returns for a device (links, devices, invite accept). */
export interface RelayDevice { id: string; name: string; signPub: string; boxPub: string; boxSig: string; lastSeen?: number }

/** The exact text a device signs to bind its encryption key to its identity (feedback-server/src/peers.auth.ts boxBindingText). */
export const boxBinding = (id: string, boxPub: string): string => `v1|${id}|${boxPub}`;

/** True when the id is the hash of the signing key and the signing key signed this box key: the relay cannot have swapped either. */
export async function deviceKeysValid(d: RelayDevice): Promise<boolean> {
  if (![d?.id, d?.signPub, d?.boxPub, d?.boxSig].every((s) => typeof s === "string")) return false;
  return (await deviceIdOf(d.signPub)) === d.id && (await verify(d.signPub, boxBinding(d.id, d.boxPub), d.boxSig));
}

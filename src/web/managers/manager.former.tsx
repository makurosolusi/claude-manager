import { personName } from "../../host/manager.people.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ formerly: (name: string) => `Formerly ${name}` }, { formerly: (name) => `Dulu ${name}` });

/** The manager's newest former name, in words; nothing when it has none. The name is React text: it may be one the owner typed. */
export function Formerly({ aliases }: { aliases?: readonly string[] }) {
  const last = aliases?.at(-1);
  if (!last) return null;
  return <p data-slot="formerly" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{SAY().formerly(personName(last))}</p>;
}

import { words } from "../../lang/lang.ts";

/** Why a button waits while its list is `rereading` (api.client.ts). */
export const REREAD_SAY = words({ wait: "Reading the list again…" }, { wait: "Membaca ulang daftarnya…" });

/** That reason, at the start of a row of dialog or form buttons. */
export const RereadNote = ({ show }: { show: boolean }) => (show ? <p role="status" className="mr-auto self-center text-xs text-muted-foreground">{REREAD_SAY().wait}</p> : null);

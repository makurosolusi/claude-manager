import { useEffect, useRef, useState } from "react";
import type { ComposerInsert } from "@/components/workspace.composer.tsx";
import { centralRedirect } from "@/lib/central.ts";
import { useAuth } from "@/lib/claude.auth.ts";
import { QUOTE_EVENT } from "@/lib/selection.actions.ts";
import type { PanelController } from "@/lib/workspace.panel.ts";

// What the two chat pages (Workspace, Central) share.

/** What the message box is to take in; Quote from the selection toolbar lands there like a mention does. */
export function useQuoteInsert() {
  const [insert, setInsert] = useState<ComposerInsert>();
  useEffect(() => {
    const on = (e: Event) => setInsert((m) => ({ text: (e as CustomEvent<string>).detail, n: (m?.n ?? 0) + 1 }));
    window.addEventListener(QUOTE_EVENT, on);
    return () => window.removeEventListener(QUOTE_EVENT, on);
  }, []);
  return [insert, setInsert] as const;
}

/** Sign-in sheet: offered once up front when Claude cannot answer (so a first message is never lost), and from a signed-out card. */
export function useSignIn(readOnly: boolean) {
  const auth = useAuth();
  const [signIn, setSignIn] = useState<{ retry?: () => void } | null>(null);
  const offered = useRef(false);
  const authState = auth.view?.state;
  useEffect(() => {
    if (readOnly || offered.current || (authState !== "signed-out" && authState !== "missing")) return;
    offered.current = true;
    setSignIn({});
  }, [authState, readOnly]);
  const openSignIn = readOnly ? undefined : (retry?: () => void) => setSignIn({ retry });
  return { auth, signIn, setSignIn, openSignIn };
}

/** Sends a Workspace address that names Central's chat to Central's page; true while it leaves, so no chat is drawn here first. */
export function useCentralRedirect(params: URLSearchParams, managers: Parameters<typeof centralRedirect>[1]): boolean {
  const to = centralRedirect(params, managers);
  useEffect(() => { if (to) location.replace(to); }, [to]);
  return to !== null;
}

/** A link from Central's page to a file (`file=`) or a reply's changes (`entry=`): shown in the files panel once the project is known. */
export function usePanelLink(ctl: Pick<PanelController, "openFile" | "openChanges">, rootId: string | undefined, params: URLSearchParams) {
  const file = params.get("file");
  const entry = params.get("entry");
  useEffect(() => {
    if (!rootId) return;
    if (file) ctl.openFile(file);
    else if (entry) ctl.openChanges(entry);
  }, [rootId, file, entry]);
}

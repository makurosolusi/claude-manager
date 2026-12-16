import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { Notify, ToastInput } from "../lib/actions.ts";
import { errorText } from "../lib/api.ts";
import { Button } from "../ui/button.tsx";

/** How long a toast stays; an Undo toast stays a bit longer. */
const TOAST_MS = 5000;
const UNDO_MS = 10000;

interface Toast extends ToastInput { key: number }

const NotifyContext = createContext<Notify>(() => {});

/** The function that shows a toast. */
export const useNotify = (): Notify => useContext(NotifyContext);

/** One toast line, with an Undo button when the toast carries one. Text renders as React text only. */
export function ToastView({ toast, onClose, onError }: { toast: ToastInput; onClose: () => void; onError: (text: string) => void }) {
  const undo = toast.undo;
  return (
    <div role="status" className={`flex items-center gap-3 rounded-md border bg-card px-3 py-2 text-sm shadow-md ${toast.tone === "error" ? "border-destructive text-destructive" : ""}`}>
      <span>{toast.text}</span>
      {undo && (
        <Button size="xs" variant="outline" onClick={() => { onClose(); undo().catch((e: unknown) => onError(errorText(e))); }}>
          Undo
        </Button>
      )}
      <Button size="xs" variant="ghost" aria-label="Dismiss" onClick={onClose}>×</Button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const close = useCallback((key: number) => setToasts((all) => all.filter((t) => t.key !== key)), []);
  const notify = useCallback<Notify>((t) => {
    const key = Date.now() + Math.random();
    setToasts((all) => [...all, { ...t, key }]);
    setTimeout(() => close(key), t.undo ? UNDO_MS : TOAST_MS);
  }, [close]);
  const value = useMemo(() => notify, [notify]);
  return (
    <NotifyContext.Provider value={value}>
      {children}
      <div className="fixed right-4 bottom-4 z-50 flex flex-col gap-2">
        {toasts.map((t) => <ToastView key={t.key} toast={t} onClose={() => close(t.key)} onError={(text) => notify({ text, tone: "error" })} />)}
      </div>
    </NotifyContext.Provider>
  );
}

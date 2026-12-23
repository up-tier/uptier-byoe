import { createContext, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';

// One shared toast/notice system (item 21), replacing ad-hoc role=status divs.
type ToastKind = 'success' | 'error' | 'info';
interface ToastItem { id: number; message: string; kind: ToastKind; }
interface ToastApi { toast: (message: string, kind?: ToastKind) => void; }
const ToastCtx = createContext<ToastApi | null>(null);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const toast = useCallback((message: string, kind: ToastKind = 'success') => {
    const id = nextId.current++;
    setToasts((t) => [...t, { id, message, kind }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  const api = useMemo(() => ({ toast }), [toast]);
  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} role="status" className={`pointer-events-auto rounded-md px-4 py-3 text-sm shadow-lg ${t.kind === 'error' ? 'bg-red-600 text-white' : t.kind === 'info' ? 'border border-surface-border bg-surface-card text-text-primary' : 'bg-emerald-500 text-slate-950'}`}>{t.message}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

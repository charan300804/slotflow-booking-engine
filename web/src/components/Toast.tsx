import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { cn } from './Ui';

export type ToastVariant = 'success' | 'error' | 'info';

export interface ToastOptions {
  title?: string;
  message: string;
  durationMs?: number;
}

export type ToastInput = string | ToastOptions;

interface ToastItem {
  id: string;
  variant: ToastVariant;
  title?: string;
  message: string;
  durationMs: number;
}

export interface ToastContextValue {
  success: (input: ToastInput, title?: string) => string;
  error: (input: ToastInput, title?: string) => string;
  info: (input: ToastInput, title?: string) => string;
  dismiss: (id: string) => void;
  clearAll: () => void;
}

const DEFAULT_DURATIONS: Record<ToastVariant, number> = {
  success: 4500,
  info: 4500,
  error: 6500,
};

const MAX_VISIBLE_TOASTS = 4;

const TOAST_STYLES: Record<ToastVariant, string> = {
  success: 'border-emerald-200 bg-white text-slate-900',
  error: 'border-rose-200 bg-white text-slate-900',
  info: 'border-teal-200 bg-white text-slate-900',
};

const TOAST_ICON_WRAPPERS: Record<ToastVariant, string> = {
  success: 'bg-emerald-50 text-emerald-700',
  error: 'bg-rose-50 text-rose-700',
  info: 'bg-teal-50 text-[#0F766E]',
};

const TOAST_ICONS: Record<ToastVariant, typeof Info> = {
  success: CheckCircle2,
  error: XCircle,
  info: Info,
};

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const Icon = TOAST_ICONS[toast.variant];
  const remainingRef = useRef<number>(toast.durationMs);
  const startedAtRef = useRef<number>(Date.now());
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef<boolean>(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleTimer = useCallback(() => {
    clearTimer();
    if (remainingRef.current <= 0) {
      onDismiss(toast.id);
      return;
    }
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      onDismiss(toast.id);
    }, remainingRef.current);
  }, [clearTimer, onDismiss, toast.id]);

  useEffect(() => {
    scheduleTimer();
    return clearTimer;
  }, [scheduleTimer, clearTimer]);

  const pauseTimer = () => {
    if (pausedRef.current) {
      return;
    }
    pausedRef.current = true;
    const elapsed = Date.now() - startedAtRef.current;
    remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    clearTimer();
  };

  const resumeTimer = () => {
    if (!pausedRef.current) {
      return;
    }
    pausedRef.current = false;
    scheduleTimer();
  };

  return (
    <div
      role={toast.variant === 'error' ? 'alert' : 'status'}
      aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
      onMouseEnter={pauseTimer}
      onMouseLeave={resumeTimer}
      onFocus={pauseTimer}
      onBlur={resumeTimer}
      className={cn(
        'animate-toast-in pointer-events-auto flex w-full items-start gap-3 rounded-xl border p-3.5 shadow-lg',
        TOAST_STYLES[toast.variant],
      )}
    >
      <span
        className={cn(
          'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
          TOAST_ICON_WRAPPERS[toast.variant],
        )}
        aria-hidden="true"
      >
        <Icon className="h-4 w-4" />
      </span>

      <div className="min-w-0 flex-1 text-sm">
        {toast.title ? (
          <p className="font-semibold text-slate-900">{toast.title}</p>
        ) : null}
        <p className={cn('text-slate-700', toast.title ? 'mt-0.5' : undefined)}>
          {toast.message}
        </p>
      </div>

      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    setToasts([]);
  }, []);

  const enqueue = useCallback(
    (variant: ToastVariant, input: ToastInput, titleArg?: string): string => {
      seqRef.current += 1;
      const id = `sf-toast-${seqRef.current}-${Date.now()}`;
      const normalized: ToastOptions =
        typeof input === 'string'
          ? { message: input, title: titleArg }
          : { ...input, title: input.title ?? titleArg };

      const item: ToastItem = {
        id,
        variant,
        title: normalized.title,
        message: normalized.message,
        durationMs: normalized.durationMs ?? DEFAULT_DURATIONS[variant],
      };

      setToasts((prev) => [...prev.slice(-(MAX_VISIBLE_TOASTS - 1)), item]);
      return id;
    },
    [],
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      success: (input, title) => enqueue('success', input, title),
      error: (input, title) => enqueue('error', input, title),
      info: (input, title) => enqueue('info', input, title),
      dismiss,
      clearAll,
    }),
    [enqueue, dismiss, clearAll],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        role="region"
        aria-label="Notifications"
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2.5"
      >
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return ctx;
}

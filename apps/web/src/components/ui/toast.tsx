import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils.js';

export type ToastVariant = 'default' | 'error';

interface ToastState {
  id: number;
  message: string;
  variant: ToastVariant;
  durationMs: number;
}

type ToastListener = (toast: ToastState | null) => void;

const DEFAULT_TOAST_DURATION_MS = 2800;
const listeners = new Set<ToastListener>();
let activeToast: ToastState | null = null;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;
let nextToastId = 1;

function notifyListeners() {
  for (const listener of listeners) {
    listener(activeToast);
  }
}

// 全局顶部轻提示（从屏幕上方弹出，停留数秒自动消失）
export function showToast(
  message: string,
  options?: { variant?: ToastVariant; durationMs?: number },
): void {
  const trimmed = message.trim();
  if (!trimmed) return;
  if (dismissTimer) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
  const durationMs = options?.durationMs ?? DEFAULT_TOAST_DURATION_MS;
  activeToast = {
    id: nextToastId++,
    message: trimmed,
    variant: options?.variant ?? 'default',
    durationMs,
  };
  notifyListeners();
  dismissTimer = setTimeout(() => {
    activeToast = null;
    dismissTimer = null;
    notifyListeners();
  }, durationMs);
}

// 全局顶部 Toast 容器：从页面顶部弹出并叠加渐变边框与高对比阴影，避免正文重排
export function Toaster() {
  const [toast, setToast] = useState<ToastState | null>(() => activeToast);

  useEffect(() => {
    listeners.add(setToast);
    return () => {
      listeners.delete(setToast);
    };
  }, []);

  if (!toast || typeof document === 'undefined') return null;

  return createPortal(
    <div
      aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
      className="pointer-events-none fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-[70] flex justify-center px-4 sm:top-5"
      data-slot="toaster"
    >
      <div
        key={toast.id}
        className={cn(
          'pointer-events-auto max-w-[min(24rem,calc(100vw-2rem))] animate-[ac-toast-drop_220ms_cubic-bezier(0.16,1,0.3,1)] rounded-2xl p-[1.5px]',
          toast.variant === 'error'
            ? 'bg-gradient-to-r from-destructive/75 via-destructive to-destructive/80 shadow-[var(--ac-shadow-md)]'
            : 'bg-gradient-to-r from-accent via-primary to-ring shadow-[var(--ac-shadow-md)]',
        )}
      >
        <div
          className={cn(
            'rounded-[calc(1rem-1.5px)] px-5 py-3 text-center text-sm font-medium backdrop-blur-md transition-opacity duration-200',
            toast.variant === 'error'
              ? 'bg-destructive text-destructive-foreground'
              : 'bg-[var(--ac-dark-pill-bg)] text-[var(--ac-dark-pill-fg)]',
          )}
          role="status"
        >
          {toast.message}
        </div>
      </div>
    </div>,
    document.body,
  );
}

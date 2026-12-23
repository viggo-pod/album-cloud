// 全局 React 确认弹窗组件与 Hook：替代浏览器原生阻塞式 window.confirm / window.alert
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { Button } from './button.js';
import { CloseButton } from './close-button.js';
import { Input } from './input.js';
import { useVirtualKeyboardOffset } from './dialog.js';
import { useI18n } from '../../design-system.js';

export interface ConfirmInputRequirement {
  label: string;
  placeholder?: string;
  expectedText: string;
  acceptedTexts?: readonly string[];
}

export interface ConfirmOptions {
  title?: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'default' | 'destructive';
  /** 高风险操作二次口令校验：仅当用户输入完全匹配时允许确认 */
  requireInput?: ConfirmInputRequirement;
}

type ConfirmFn = (options: string | ConfirmOptions) => Promise<boolean>;

interface ActiveConfirmState extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [state, setState] = useState<ActiveConfirmState | null>(null);
  const [confirmInput, setConfirmInput] = useState('');
  const keyboardOffset = useVirtualKeyboardOffset();
  const stateRef = useRef<ActiveConfirmState | null>(null);
  stateRef.current = state;

  const confirm = useCallback<ConfirmFn>((input) => {
    const options: ConfirmOptions =
      typeof input === 'string' ? { description: input } : input;
    return new Promise<boolean>((resolve) => {
      // 若已有未决弹窗，先安全取消上一个，避免 Promise 悬挂
      stateRef.current?.resolve(false);
      setConfirmInput('');
      setState({ ...options, resolve });
    });
  }, []);

  const settle = useCallback((confirmed: boolean) => {
    const current = stateRef.current;
    if (!current) return;
    setState(null);
    setConfirmInput('');
    current.resolve(confirmed);
  }, []);

  const acceptedTexts = state?.requireInput
    ? (state.requireInput.acceptedTexts ?? [state.requireInput.expectedText])
    : null;
  const inputMatched =
    !acceptedTexts || acceptedTexts.includes(confirmInput.trim());

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <DialogPrimitive.Root
        open={Boolean(state)}
        onOpenChange={(open) => {
          if (!open) settle(false);
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[var(--ac-backdrop)] backdrop-blur-[1px]" />
          <DialogPrimitive.Content
            className="fixed top-[45%] sm:top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[min(calc(100vw-32px),400px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-card p-0 text-card-foreground shadow-[var(--ac-shadow-md)] focus:outline-none transition-[transform] duration-150 ease-out"
            style={
              keyboardOffset > 0
                ? {
                    transform: `translate(-50%, calc(-50% - ${keyboardOffset}px))`,
                  }
                : undefined
            }
          >
            {state ? (
              <>
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card px-4 py-3">
                  <DialogPrimitive.Title className="m-0 min-w-0 flex-1 text-base font-semibold text-foreground">
                    {state.title ?? t('common.confirmTitle')}
                  </DialogPrimitive.Title>
                  <DialogPrimitive.Close asChild>
                    <CloseButton
                      label={state.cancelLabel ?? t('common.close')}
                      surface="surface"
                    />
                  </DialogPrimitive.Close>
                </div>
                <form
                  className="flex flex-1 flex-col gap-3 overflow-y-auto p-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (inputMatched) settle(true);
                  }}
                >
                  <DialogPrimitive.Description className="m-0 text-sm leading-relaxed text-muted-foreground">
                    {state.description}
                  </DialogPrimitive.Description>
                  {state.requireInput ? (
                    <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                      <span>{state.requireInput.label}</span>
                      <Input
                        autoComplete="off"
                        autoFocus
                        data-testid="confirm-dialog-input"
                        placeholder={
                          state.requireInput.placeholder ??
                          state.requireInput.expectedText
                        }
                        value={confirmInput}
                        onChange={(event) => setConfirmInput(event.target.value)}
                      />
                    </label>
                  ) : null}
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      data-testid="confirm-dialog-cancel"
                      size="sm"
                      type="button"
                      variant="outline"
                      onClick={() => settle(false)}
                    >
                      {state.cancelLabel ?? t('common.cancel')}
                    </Button>
                    <Button
                      data-testid="confirm-dialog-confirm"
                      disabled={!inputMatched}
                      size="sm"
                      type="submit"
                      variant={state.variant ?? 'destructive'}
                    >
                      {state.confirmLabel ?? t('common.confirm')}
                    </Button>
                  </div>
                </form>
              </>
            ) : null}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error('useConfirm must be used within ConfirmDialogProvider');
  }
  return ctx;
}

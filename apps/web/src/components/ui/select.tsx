import * as React from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';

import { cn } from '@/lib/utils.js';

const EMPTY_OPTION_SENTINEL = '__ac_select_empty__';

interface ParsedOption {
  value: string;
  radixValue: string;
  label: string;
  disabled: boolean;
}

function nodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeText).join('');
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return nodeText(node.props.children);
  }
  return '';
}

function toRadixValue(value: string): string {
  return value === '' ? EMPTY_OPTION_SENTINEL : value;
}

function fromRadixValue(radixValue: string): string {
  return radixValue === EMPTY_OPTION_SENTINEL ? '' : radixValue;
}

function extractOptions(children: React.ReactNode): ParsedOption[] {
  const options: ParsedOption[] = [];
  const seen = new Set<string>();
  const collect = (nodes: React.ReactNode) => {
    for (const child of React.Children.toArray(nodes)) {
      if (!React.isValidElement(child)) continue;
      if (child.type === React.Fragment) {
        const fragmentProps = child.props as { children?: React.ReactNode };
        collect(fragmentProps.children);
        continue;
      }
      if (child.type === 'optgroup') {
        const groupProps = child.props as { children?: React.ReactNode };
        collect(groupProps.children);
        continue;
      }
      if (child.type === 'option') {
        const optionProps = child.props as React.OptionHTMLAttributes<HTMLOptionElement>;
        const label = nodeText(optionProps.children).trim();
        const value =
          optionProps.value !== undefined ? String(optionProps.value) : label;
        const radixValue = toRadixValue(value);
        // Radix Select 要求每个 Item 的 value 唯一且非空
        if (seen.has(radixValue)) continue;
        seen.add(radixValue);
        options.push({
          value,
          radixValue,
          label,
          disabled: Boolean(optionProps.disabled),
        });
      }
    }
  };
  collect(children);
  return options;
}

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & {
  'data-testid'?: string;
};

// 基于 @radix-ui/react-select 封装的统一 Select 适配器：
// 1. 保持既有 <Select><option /></Select> 调用契约不变；
// 2. 原生接入 Radix DismissableLayer / RemoveScroll / FocusScope，解决模态 Dialog/Drawer 内无法点击、无法滚轮/滚动条滚动及 Escape 误关弹窗问题；
// 3. 将 Trigger 置于隐藏兼容 <select> 之前，确保 <label> 包裹时正确聚焦可见触发按钮；
// 4. 在 Content/Viewport 上标记 data-vaul-no-drag 并阻止 pointer/wheel 合成事件冒泡至 Vaul 抽屉。
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  (
    {
      className,
      children,
      disabled,
      value,
      defaultValue,
      onChange,
      id,
      name,
      required,
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      'aria-describedby': ariaDescribedBy,
      'aria-invalid': ariaInvalid,
      'data-testid': dataTestId,
      ...props
    },
    ref,
  ) => {
    const selectRef = React.useRef<HTMLSelectElement | null>(null);
    const triggerRef = React.useRef<HTMLButtonElement | null>(null);
    const [open, setOpen] = React.useState(false);
    const options = React.useMemo(() => extractOptions(children), [children]);

    // 监听 window 捕获阶段 Escape：确保在双版本 DismissableLayer（Dialog/Vaul 1.2.2 vs Select 1.2.5）下
    // 按 Escape 仅关闭下拉框而不连带关闭外层 Drawer/Dialog
    React.useEffect(() => {
      if (!open) return undefined;
      const handleEscapeCapture = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      };
      window.addEventListener('keydown', handleEscapeCapture, true);
      return () => {
        window.removeEventListener('keydown', handleEscapeCapture, true);
      };
    }, [open]);
    const isControlled = value !== undefined;
    const [uncontrolledValue, setUncontrolledValue] = React.useState<string>(() => {
      if (defaultValue !== undefined) return String(defaultValue);
      return options[0]?.value ?? '';
    });
    const currentValue = isControlled ? String(value) : uncontrolledValue;
    const selectedOption =
      options.find((opt) => opt.value === currentValue) ??
      (isControlled ? undefined : options[0]);
    const radixCurrentValue = selectedOption
      ? selectedOption.radixValue
      : isControlled
        ? undefined
        : '';

    const mergeSelectRef = React.useCallback(
      (node: HTMLSelectElement | null) => {
        selectRef.current = node;
        if (typeof ref === 'function') {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      },
      [ref],
    );

    const handleRadixValueChange = React.useCallback(
      (nextRadixValue: string) => {
        const nextVal = fromRadixValue(nextRadixValue);
        if (!isControlled) {
          setUncontrolledValue(nextVal);
        }
        const selectEl = selectRef.current;
        if (selectEl) {
          const setter = Object.getOwnPropertyDescriptor(
            HTMLSelectElement.prototype,
            'value',
          )?.set;
          setter?.call(selectEl, nextVal);
          selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
      },
      [isControlled],
    );

    return (
      <div
        className={cn('relative inline-flex w-full items-center', className)}
        data-slot="select"
      >
        <SelectPrimitive.Root
          disabled={disabled}
          name={name}
          open={open}
          required={required}
          value={radixCurrentValue}
          onOpenChange={setOpen}
          onValueChange={handleRadixValueChange}
        >
          <SelectPrimitive.Trigger
            ref={triggerRef}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className="group flex min-h-8 w-full cursor-pointer items-center justify-between gap-1.5 rounded-[var(--ac-btn-radius)] border border-input bg-card px-2.5 py-1 text-left text-xs font-normal text-foreground shadow-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            data-slot="select-trigger"
            data-testid={dataTestId}
            id={id}
          >
            <span className="min-w-0 flex-1 truncate">
              <SelectPrimitive.Value placeholder="" />
            </span>
            <SelectPrimitive.Icon asChild>
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-180"
              />
            </SelectPrimitive.Icon>
          </SelectPrimitive.Trigger>
          <SelectPrimitive.Portal>
            <SelectPrimitive.Content
              className="pointer-events-auto z-[65] max-h-[min(var(--radix-select-content-available-height,240px),240px)] min-w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-16px)] overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-popover text-popover-foreground shadow-[var(--ac-shadow-md)]"
              collisionPadding={8}
              data-slot="select-content"
              data-vaul-no-drag=""
              position="popper"
              sideOffset={4}
              onPointerDown={(event) => event.stopPropagation()}
              onPointerMove={(event) => event.stopPropagation()}
              onWheel={(event) => event.stopPropagation()}
            >
              <SelectPrimitive.Viewport
                className="ac-select-viewport max-h-[min(var(--radix-select-content-available-height,240px),240px)] overflow-y-auto overscroll-contain p-1"
                data-vaul-no-drag=""
              >
                {options.map((opt) => (
                  <SelectPrimitive.Item
                    key={opt.radixValue}
                    className="relative flex min-h-8 w-full cursor-pointer select-none items-center justify-between gap-2 rounded-[calc(var(--ac-panel-radius)-2px)] px-2.5 py-1 text-left text-xs text-popover-foreground outline-none transition-colors data-[disabled]:cursor-not-allowed data-[highlighted]:bg-accent data-[state=checked]:bg-accent data-[highlighted]:text-accent-foreground data-[state=checked]:font-medium data-[state=checked]:text-accent-foreground data-[disabled]:opacity-45 sm:text-sm"
                    data-slot="select-item"
                    disabled={opt.disabled}
                    value={opt.radixValue}
                  >
                    <SelectPrimitive.ItemText>
                      <span className="truncate">{opt.label}</span>
                    </SelectPrimitive.ItemText>
                    <SelectPrimitive.ItemIndicator className="inline-flex shrink-0 items-center">
                      <Check aria-hidden="true" className="size-3.5 shrink-0" />
                    </SelectPrimitive.ItemIndicator>
                  </SelectPrimitive.Item>
                ))}
              </SelectPrimitive.Viewport>
            </SelectPrimitive.Content>
          </SelectPrimitive.Portal>
        </SelectPrimitive.Root>
        {/* 保留隐藏原生 <select> 放在 Trigger 之后，以兼容 ref 绑定与既有 onChange 回调，避免抢占外层 <label> 焦点 */}
        <select
          ref={mergeSelectRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full opacity-0"
          defaultValue={defaultValue}
          disabled={disabled}
          name={name}
          required={required}
          tabIndex={-1}
          value={value}
          onChange={(event) => {
            if (!isControlled) {
              setUncontrolledValue(event.currentTarget.value);
            }
            onChange?.(event);
          }}
          {...props}
        >
          {children}
        </select>
      </div>
    );
  },
);
Select.displayName = 'Select';
